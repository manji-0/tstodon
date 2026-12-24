import { sql } from "drizzle-orm";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import {
  type AccountStanding,
  type InstanceIdentity,
  type MentionAncestor,
  NotificationPolicy,
  type NotificationPolicyAction,
  type NotificationSender,
  type ThreadStatus,
} from "@tstodon/domain";
import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import { findAccountStanding } from "./account-moderation-store";
import { findAccountProfile } from "./account-profile-store";
import { findAccountById } from "./account-store";
import { parseRows, type RepositoryError, runD1 } from "./d1";
import { listDomainBlockLimits } from "./domain-block-limits";
import { listShownRemoteStatusMentions, listStatusMentions } from "./mention-store";
import { findNotificationPolicy, isSenderAccepted } from "./notification-policy-store";
import { RemoteAccountId } from "./remote-account-id";
import { getRemoteActorModeration } from "./remote-actor-moderation-store";
import { findRemoteActorByUri } from "./remote-actor-store";
import { findRemoteStatusById } from "./remote-status-store";
import { findStatusById } from "./status-store";
import { listThreadAncestors } from "./thread-context";

export type NotificationDisposition = NotificationPolicyAction;

type DispositionInput = Readonly<{
  recipientId: string;
  senderId: string;
  kind: string;
  statusId?: string | undefined;
}>;

/** The sender of a notification, as the tables name it. */
type Sender =
  | Readonly<{ kind: "Local"; accountId: string }>
  | Readonly<{ kind: "Remote"; actorUri: string }>;

const FollowFactsRow = z.object({
  followed: z.number(),
  follows_since: z.string().nullable(),
  created_at: z.string().nullable(),
});

type FollowFacts = Pick<
  NotificationSender,
  "followedByRecipient" | "followsRecipientSince" | "createdAt"
>;

/**
 * The accepted follows between the recipient and the sender, and when this
 * server first stored the sender, in one read. A local account's `createdAt`
 * comes with its account row instead, and a remote actor's `published` date
 * takes the place of the stored time when it has one.
 */
const followFacts = async (
  db: D1Database,
  recipientId: string,
  sender: Sender,
): Promise<Result<FollowFacts, RepositoryError>> =>
  runD1(async () => {
    const statement =
      sender.kind === "Local"
        ? d1PrepareTyped(
            db,
            sql`SELECT
                 EXISTS (SELECT 1 FROM ${t.follows}
                   WHERE follower_account_id = ${recipientId} AND target_account_id = ${sender.accountId} AND kind = 'Accepted') AS followed,
                 (SELECT created_at FROM ${t.follows}
                   WHERE follower_account_id = ${sender.accountId} AND target_account_id = ${recipientId} AND kind = 'Accepted') AS follows_since,
                 NULL AS created_at`,
          )
        : d1PrepareTyped(
            db,
            sql`SELECT
                 EXISTS (SELECT 1 FROM ${t.outboundFollows}
                   WHERE account_id = ${recipientId} AND actor_uri = ${sender.actorUri} AND state = 'Accepted') AS followed,
                 (SELECT created_at FROM ${t.remoteFollows}
                   WHERE target_account_id = ${recipientId} AND remote_actor_uri = ${sender.actorUri}
                     AND remote_request_kind = 'Fulfilled') AS follows_since,
                 (SELECT created_at FROM ${t.remoteActors} WHERE actor_uri = ${sender.actorUri}) AS created_at`,
          );
    const [row] = parseRows(FollowFactsRow, (await statement.all()).results);
    return {
      followedByRecipient: row?.followed === 1,
      followsRecipientSince: row?.follows_since ?? undefined,
      createdAt: row?.created_at ?? "",
    };
  });

/** The mention's status, when this server holds it. */
const mentionStatus = async (
  db: D1Database,
  sender: Sender,
  statusId: string,
): Promise<Result<ThreadStatus | undefined, RepositoryError>> => {
  if (sender.kind === "Local") {
    const status = await findStatusById(db, statusId);
    return status.map((found) => (found ? { kind: "Local", status: found } : undefined));
  }
  const status = await findRemoteStatusById(db, statusId);
  return status.map((found) => (found ? { kind: "Remote", status: found } : undefined));
};

/**
 * Mastodon's `private_mention_not_in_response?`: the notification is a
 * mention on a direct status, and nothing the recipient wrote above it in
 * the thread makes it an answer (`NotificationPolicy.answersRecipient`).
 */
const unansweredPrivateMention = async (
  db: D1Database,
  identity: InstanceIdentity,
  input: DispositionInput,
  sender: Sender,
  status: Result<ThreadStatus | undefined, RepositoryError>,
): Promise<Result<boolean, RepositoryError>> => {
  if (status.isErr()) {
    return err(status.error);
  }
  if (!status.value || status.value.status.visibility.kind !== "Direct") {
    return ok(false);
  }
  const above = await listThreadAncestors(
    db,
    identity,
    status.value,
    NotificationPolicy.ancestorLimit,
  );
  if (above.isErr()) {
    return err(above.error);
  }
  const idsOf = (kind: ThreadStatus["kind"]): string[] =>
    above.value.filter((ancestor) => ancestor.kind === kind).map((ancestor) => ancestor.status.id);
  const [localMentions, remoteMentions] = await Promise.all([
    listStatusMentions(db, idsOf("Local")),
    listShownRemoteStatusMentions(db, idsOf("Remote")),
  ]);
  if (localMentions.isErr()) {
    return err(localMentions.error);
  }
  if (remoteMentions.isErr()) {
    return err(remoteMentions.error);
  }
  const ancestors = above.value.toReversed().map((ancestor): MentionAncestor => {
    const mentions = (ancestor.kind === "Local" ? localMentions.value : remoteMentions.value).get(
      ancestor.status.id,
    );
    return {
      byRecipient: ancestor.kind === "Local" && ancestor.status.accountId === input.recipientId,
      direct: ancestor.status.visibility.kind === "Direct",
      mentionsSender:
        sender.kind === "Local"
          ? (mentions?.accountIds.includes(sender.accountId) ?? false)
          : (mentions?.actorUris.includes(sender.actorUri) ?? false),
    };
  });
  return ok(!NotificationPolicy.answersRecipient(ancestors));
};

type SenderProfile = Readonly<{
  standing: AccountStanding;
  bot: boolean;
  /** A remote actor's `published` date, when its document gave one. */
  published: string | undefined;
}>;

/** The sender's standing, whether it is a bot, and when a remote actor says it was created. */
const senderProfile = async (
  db: D1Database,
  sender: Sender,
): Promise<Result<SenderProfile, RepositoryError>> => {
  if (sender.kind === "Local") {
    const [standing, profile] = await Promise.all([
      findAccountStanding(db, sender.accountId),
      findAccountProfile(db, sender.accountId),
    ]);
    if (standing.isErr()) {
      return err(standing.error);
    }
    return profile.map((found) => ({
      standing: standing.value,
      bot: found.bot,
      published: undefined,
    }));
  }
  const [moderation, domainLimits, actor] = await Promise.all([
    getRemoteActorModeration(db, sender.actorUri),
    listDomainBlockLimits(db, [sender.actorUri]),
    findRemoteActorByUri(db, sender.actorUri),
  ]);
  if (moderation.isErr()) {
    return err(moderation.error);
  }
  if (domainLimits.isErr()) {
    return err(domainLimits.error);
  }
  // A domain block's silence counts as the admin's own, as Mastodon's
  // `filter_limited_accounts?` reads `silenced?`.
  const own = moderation.value.standing;
  const domainSilenced = domainLimits.value.get(sender.actorUri)?.silenced === true;
  return actor.map((found) => ({
    standing: own.kind === "InGoodStanding" && domainSilenced ? { kind: "Silenced" } : own,
    bot: found?.profile.bot ?? false,
    published: found?.profile.publishedAt ?? undefined,
  }));
};

/** What `NotificationPolicy.disposition` needs to know about the sender. */
const senderFacts = async (
  db: D1Database,
  identity: InstanceIdentity,
  policy: NotificationPolicy,
  input: DispositionInput,
  sender: Sender,
  mentioning: Result<ThreadStatus | undefined, RepositoryError>,
  profile: Result<SenderProfile, RepositoryError>,
  follows: Result<FollowFacts, RepositoryError>,
  localCreatedAt: string | undefined,
): Promise<Result<NotificationSender, RepositoryError>> => {
  if (profile.isErr()) {
    return err(profile.error);
  }
  if (follows.isErr()) {
    return err(follows.error);
  }
  const unanswered = NotificationPolicy.readsPrivateMention(
    policy,
    follows.value.followedByRecipient,
  )
    ? await unansweredPrivateMention(db, identity, input, sender, mentioning)
    : ok(false);
  if (unanswered.isErr()) {
    return err(unanswered.error);
  }
  // Mastodon's `ProcessAccountService` sets a remote account's `created_at`
  // to the actor's `published` date, and to the time it saves the row only
  // without one.
  return ok({
    standing: profile.value.standing,
    bot: profile.value.bot,
    ...follows.value,
    createdAt: localCreatedAt ?? profile.value.published ?? follows.value.createdAt,
    unansweredPrivateMention: unanswered.value,
  });
};

/**
 * The recipient's notification policy applied to this notification, as
 * Mastodon's `NotifyService` applies it to local and remote senders alike.
 * An accepted sender always gets through, and a sender id that is neither a
 * local account nor a remote one is accepted.
 */
export const notificationDisposition = async (
  db: D1Database,
  identity: InstanceIdentity,
  input: DispositionInput,
): Promise<Result<NotificationDisposition, RepositoryError>> => {
  const actorUri = RemoteAccountId.decode(input.senderId);
  const sender: Sender = actorUri.isOk()
    ? { kind: "Remote", actorUri: actorUri.value }
    : { kind: "Local", accountId: input.senderId };
  // All read with the acceptance check, not after it: an accepted sender is
  // rare, a serial round is not. A mention's status is read for its visibility.
  const [accepted, policy, account, profile, follows, mentioning] = await Promise.all([
    isSenderAccepted(db, input.recipientId, input.senderId),
    findNotificationPolicy(db, input.recipientId),
    sender.kind === "Local" ? findAccountById(db, input.senderId) : ok(undefined),
    senderProfile(db, sender),
    followFacts(db, input.recipientId, sender),
    input.kind === "mention" && input.statusId
      ? mentionStatus(db, sender, input.statusId)
      : ok(undefined),
  ]);
  if (accepted.isErr()) {
    return err(accepted.error);
  }
  if (accepted.value) {
    return ok("accept");
  }
  if (policy.isErr()) {
    return err(policy.error);
  }
  if (account.isErr()) {
    return err(account.error);
  }
  if (sender.kind === "Local" && !account.value) {
    return ok("accept");
  }
  const facts = await senderFacts(
    db,
    identity,
    policy.value,
    input,
    sender,
    mentioning,
    profile,
    follows,
    account.value?.createdAt,
  );
  return facts.map((found) => NotificationPolicy.disposition(policy.value, found, Date.now()));
};
