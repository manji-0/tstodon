import type { ApiNotificationJSON } from "@tstodon/api";
import { afterResponse } from "./after-response";
import { assertNever } from "@tstodon/core";
import {
  FediRole,
  type FediRoleValue,
  type FindMutedThreadStatusIds,
  type FindNotificationGroupBucket,
  type HoldNotification,
  type InsertNotification,
  type KeepOutOfConversations,
  AccountPresentation,
  LocalFollow,
  type MentionedPost,
  type NewNotification,
  NotificationGroup,
  type NotificationPolicyAction,
  type PublishNotification,
  type ResolveNotificationDisposition,
  type ScreenSender,
  type SenderScreening,
  type ThreadStatus,
} from "@tstodon/domain";
import type { Result } from "neverthrow";
import { err, ok } from "neverthrow";
import { listAdminAccountIds } from "./account-admin-store";
import type { RepositoryError } from "./d1";
import type { FollowWrite } from "./follow-store";
import { holdNotification, keepOutOfConversations } from "./notification-policy-store";
import { findOutboundFollow } from "./outbound-follow-store";
import { notificationDisposition } from "./notification-policy";
import { isActorDomainBlocked } from "./domain-block-store";
import { RemoteAccountId } from "./remote-account-id";
import { localAccountPresentations } from "./account-presentation";
import { findActiveMute, findBlock, silencesAnyOf } from "./block-mute-store";
import { findRemoteBlock } from "./remote-block-store";
import { mastodonNotification } from "./notification-documents";
import {
  findNotificationById,
  findNotificationGroupBucket,
  insertNotification,
  insertNotificationOnce,
} from "./notification-store";
import { nowIso } from "./clock";
import { enqueuePushDeliveries } from "./push-delivery";
import { parseInstanceIdentity } from "./runtime-config";
import { mutedThreadStatusIds } from "./status-mute-store";
import { publishToAccount } from "./stream-publish";

/**
 * Notification kinds that bypass the recipient's notification policy: the
 * types Mastodon 4.7.5 marks `filterable: false` in `Notification::PROPERTIES`.
 * A silenced sender still drops them (`deliverNotification`).
 */
const POLICY_EXEMPT_KINDS: ReadonlyArray<string> = [
  "status",
  "poll",
  "update",
  "quoted_update",
  "severed_relationships",
  "moderation_warning",
  "annual_report",
  "admin.sign_up",
  "admin.report",
  "collection_update",
];

/**
 * The kinds an account is still notified of about itself, as Mastodon's
 * `DropCondition#drop?` exempts them from `from_self?`.
 */
const SELF_NOTIFIED_KINDS: ReadonlyArray<string> = [
  "poll",
  "severed_relationships",
  "moderation_warning",
  "annual_report",
];

const DROP = { kind: "Drop" } as const satisfies SenderScreening;
const BYPASS = { kind: "Bypass" } as const satisfies SenderScreening;
const SCREEN = { kind: "Screen" } as const satisfies SenderScreening;

/** What delivering a notification reads and writes. */
export type NotifyContracts = Readonly<{
  screenSender: ScreenSender;
  resolveDisposition: ResolveNotificationDisposition;
  findMutedThreadStatusIds: FindMutedThreadStatusIds;
  now: () => string;
  findGroupBucket: FindNotificationGroupBucket;
  insertNotification: InsertNotification;
  holdNotification: HoldNotification;
  keepOutOfConversations: KeepOutOfConversations;
  publishNotification: PublishNotification;
}>;

/**
 * Record a notification as the recipient's policy decides: delivered, held
 * back as a request, or dropped outright. As Mastodon's NotifyService, the
 * sender is screened first: a suspended recipient is notified of nothing,
 * nothing of any kind comes from the recipient itself or a sender it
 * silenced, and a staff mention skips every filter. A mention also needs its
 * post (`mentionedPost`) to be screened as Mastodon's `blocked_mention?`.
 * The non-filterable kinds then bypass the policy.
 */
export const deliverNotification = async (
  contracts: NotifyContracts,
  input: NewNotification,
  mentionedPost?: MentionedPost,
): Promise<Result<void, RepositoryError>> => {
  const screening = await contracts.screenSender(input, mentionedPost);
  if (screening.isErr()) {
    return err(screening.error);
  }
  switch (screening.value.kind) {
    case "Drop":
      return ok(undefined);
    case "Bypass":
      return recordNotification(contracts, input, "accept", await groupKeyOf(contracts, input));
    case "Screen":
      return deliverScreened(contracts, input);
    default:
      return assertNever(screening.value);
  }
};

const deliverScreened = async (
  contracts: NotifyContracts,
  input: NewNotification,
): Promise<Result<void, RepositoryError>> => {
  // Independent reads: concurrent, so they share their D1 rounds.
  const [disposition, muted, groupKey] = await Promise.all([
    POLICY_EXEMPT_KINDS.includes(input.kind)
      ? ok("accept" as const)
      : contracts.resolveDisposition({
          recipientId: input.accountId,
          senderId: input.fromAccountId,
          kind: input.kind,
          statusId: input.statusId,
        }),
    input.statusId
      ? contracts.findMutedThreadStatusIds(input.accountId, [input.statusId])
      : ok(new Set<string>()),
    groupKeyOf(contracts, input),
  ]);
  if (disposition.isErr()) {
    return err(disposition.error);
  }
  if (disposition.value === "drop") {
    return dropped(contracts, input);
  }
  // As Mastodon's NotifyService: nothing about a status in a conversation the
  // recipient muted, so the list, groups, unread count, and push all agree.
  if (muted.isErr()) {
    return err(muted.error);
  }
  if (input.statusId && muted.value.has(input.statusId)) {
    return dropped(contracts, input);
  }
  return recordNotification(contracts, input, disposition.value, groupKey);
};

/**
 * A notification the policy or a muted conversation drops: as Mastodon's
 * `NotifyService` returns on `drop?`, a dropped mention's direct status never
 * joins the recipient's conversations.
 */
const dropped = (
  contracts: NotifyContracts,
  input: NewNotification,
): Promise<Result<void, RepositoryError>> =>
  input.kind === "mention" && input.statusId !== undefined
    ? contracts.keepOutOfConversations(input)
    : Promise.resolve(ok(undefined));

/** The key Mastodon's `set_group_key!` stores: none for a type it does not group. */
const groupKeyOf = async (
  contracts: NotifyContracts,
  input: NewNotification,
): Promise<Result<string | undefined, RepositoryError>> => {
  const prefix = NotificationGroup.typePrefix(input);
  if (prefix === undefined) {
    return ok(undefined);
  }
  const previous = await contracts.findGroupBucket(input.accountId, prefix);
  return previous.map((bucket) => NotificationGroup.groupKey(prefix, bucket, contracts.now()));
};

const recordNotification = async (
  contracts: NotifyContracts,
  input: NewNotification,
  disposition: Exclude<NotificationPolicyAction, "drop">,
  readGroupKey: Result<string | undefined, RepositoryError>,
): Promise<Result<void, RepositoryError>> => {
  // A notification the policy holds (`filtered?`) has no group.
  const groupKey = disposition === "filter" ? ok(undefined) : readGroupKey;
  if (groupKey.isErr()) {
    return err(groupKey.error);
  }
  const inserted = await contracts.insertNotification(input, groupKey.value);
  if (inserted.isErr()) {
    return err(inserted.error);
  }
  // Already recorded: whoever inserted it holds, publishes and pushes it.
  if (inserted.value === undefined) {
    return ok(undefined);
  }
  const notificationId = inserted.value;
  if (disposition === "filter") {
    return contracts.holdNotification(notificationId, input);
  }
  await contracts.publishNotification(input.accountId, notificationId);
  return ok(undefined);
};

/** The D1, stream and push adapters behind `NotifyContracts`. */
const notifyContracts = (env: Env): NotifyContracts => {
  const identity = parseInstanceIdentity(env);
  return {
    screenSender: (notification, mentionedPost) =>
      screenSender(env.DB, notification, mentionedPost),
    resolveDisposition: (notification) =>
      identity.isOk()
        ? notificationDisposition(env.DB, identity.value, notification)
        : Promise.resolve(
            err({ kind: "RepositoryError", message: "invalid instance configuration" }),
          ),
    findMutedThreadStatusIds: (accountId, statusIds) =>
      identity.isOk()
        ? mutedThreadStatusIds(env.DB, identity.value, accountId, statusIds)
        : Promise.resolve(ok(new Set())),
    now: nowIso,
    findGroupBucket: (accountId, typePrefix) =>
      findNotificationGroupBucket(env.DB, accountId, typePrefix),
    insertNotification: (notification, groupKey) =>
      insertNotification(env.DB, notification, groupKey),
    holdNotification: (notificationId, notification) =>
      holdNotification(
        env.DB,
        notificationId,
        notification.accountId,
        notification.fromAccountId,
        notification.statusId,
        notification.kind === "mention",
      ),
    keepOutOfConversations: (notification) =>
      notification.statusId === undefined
        ? Promise.resolve(ok(undefined))
        : keepOutOfConversations(
            env.DB,
            notification.accountId,
            notification.fromAccountId,
            notification.statusId,
          ),
    // The stream render and push fan-out read about forty statements; the
    // notification row is already written, so they run after the response.
    publishNotification: (accountId, notificationId) => {
      afterResponse("NotificationPublishFailed", async () => {
        const streamed = await streamedNotification(env, accountId, notificationId);
        if (streamed) {
          await publishToAccount(env, accountId, { kind: "notification", payload: streamed });
        }
        await enqueuePushDeliveries(env, accountId, notificationId);
      });
      return Promise.resolve();
    },
  };
};

export const notifyAccount = (
  env: Env,
  input: NewNotification,
  mentionedPost?: MentionedPost,
): Promise<Result<void, RepositoryError>> =>
  deliverNotification(notifyContracts(env), input, mentionedPost);

/**
 * The `MentionedPost` of a post that mentions `mentioned` (local account ids
 * and remote actor URIs) and replies to `replyTo`.
 */
export const mentionedPost = (
  mentioned: ReadonlyArray<string>,
  replyTo: ThreadStatus | undefined,
): MentionedPost => ({
  involvedAccounts: [
    ...mentioned,
    ...(replyTo === undefined
      ? []
      : [replyTo.kind === "Local" ? replyTo.status.accountId : replyTo.status.actorUri]),
  ],
});

/** Notify the target of a follow `followAccount` created; following again does not notify. */
export const notifyNewFollow = async (
  env: Env,
  followerId: string,
  targetId: string,
  written: FollowWrite,
): Promise<Result<void, RepositoryError>> =>
  written.kind === "Created"
    ? notifyAccount(env, {
        accountId: targetId,
        fromAccountId: followerId,
        kind: LocalFollow.notificationKind(written.follow),
      })
    : ok(undefined);

/**
 * The Notification entity the streaming API sends, as `GET
 * /api/v1/notifications/:id` renders it, with the `group_key` the web UI
 * files it under.
 */
const streamedNotification = async (
  env: Env,
  recipientId: string,
  notificationId: string,
): Promise<ApiNotificationJSON | undefined> => {
  const identity = parseInstanceIdentity(env);
  const row = await findNotificationById(env.DB, recipientId, notificationId);
  if (identity.isErr() || row.isErr() || !row.value) {
    return undefined;
  }
  const rendered = await mastodonNotification(env, identity.value, row.value, recipientId);
  return rendered.isOk() ? rendered.value : undefined;
};

/**
 * The recipient and sender checks of Mastodon's `DropCondition#drop?`, with
 * `blocked_mention?` for a mention. Blocks and mutes name a remote account by
 * its actor URI and a local one by its account id; only a remote sender has
 * a domain to block.
 */
const screenSender = async (
  db: D1Database,
  notification: NewNotification,
  mentionedPost: MentionedPost | undefined,
): Promise<Result<SenderScreening, RepositoryError>> => {
  const recipientId = notification.accountId;
  const sender = notification.fromActorUri ?? notification.fromAccountId;
  const localMention = notification.kind === "mention" && !notification.fromActorUri;
  // Every notification pays for these checks, so they run in one round; the
  // order of the decisions below is unchanged.
  const [recipient, blocked, muted, blockedBySender, staff, involved] = await Promise.all([
    localAccountPresentations(db, [recipientId]),
    findBlock(db, recipientId, sender),
    findActiveMute(db, recipientId, sender),
    findRemoteBlock(db, notification.fromActorUri ?? "", recipientId),
    localMention ? isStaffSender(db, notification.fromAccountId, recipientId) : ok(false),
    notification.kind === "mention" && mentionedPost
      ? silencesAnyOf(db, recipientId, mentionedPost.involvedAccounts)
      : ok(false),
  ]);
  if (recipient.isErr()) {
    return err(recipient.error);
  }
  const presentation = recipient.value.get(recipientId);
  if (presentation && !AccountPresentation.available(presentation)) {
    return ok(DROP);
  }
  if (notification.fromAccountId === recipientId) {
    return ok(SELF_NOTIFIED_KINDS.includes(notification.kind) ? SCREEN : DROP);
  }
  if (staff.isErr()) {
    return err(staff.error);
  }
  if (staff.value) {
    return ok(BYPASS);
  }
  if (blocked.isErr()) {
    return err(blocked.error);
  }
  if (muted.isErr()) {
    return err(muted.error);
  }
  if (blockedBySender.isErr()) {
    return err(blockedBySender.error);
  }
  if (blocked.value || blockedBySender.value || muted.value?.notifications) {
    return ok(DROP);
  }
  if (involved.isErr()) {
    return err(involved.error);
  }
  if (involved.value) {
    return ok(DROP);
  }
  const actorUri = notification.fromActorUri;
  if (!actorUri) {
    return ok(SCREEN);
  }
  const domainBlocked = await isActorDomainBlocked(db, recipientId, actorUri);
  if (domainBlocked.isErr()) {
    return err(domainBlocked.error);
  }
  if (!domainBlocked.value) {
    return ok(SCREEN);
  }
  // The recipient's own follow outweighs its block of the sender's domain.
  const follow = await findOutboundFollow(db, recipientId, actorUri);
  return follow.map((found) => (found?.state.kind === "Accepted" ? SCREEN : DROP));
};

/**
 * Mastodon's `from_staff?`: a local sender whose role bypasses the
 * recipient's blocks. Roles come from the sign-in user's `role` column,
 * which `ADMIN_USERNAMES` seeds.
 */
const isStaffSender = async (
  db: D1Database,
  senderId: string,
  recipientId: string,
): Promise<Result<boolean, RepositoryError>> => {
  const admins = await listAdminAccountIds(db);
  const roleOf = (ids: ReadonlyArray<string>, id: string): FediRoleValue =>
    ids.includes(id) ? FediRole.Admin : FediRole.User;
  return admins.map((ids) =>
    FediRole.bypassesBlock(roleOf(ids, senderId), roleOf(ids, recipientId)),
  );
};

type RemoteNotification = Readonly<{
  accountId: string;
  actorUri: string;
  kind: string;
  statusId?: string;
  targetAccountId?: string;
}>;

/** A notification from a remote actor, whose sender id is the actor's `r_…` account id. */
const remoteNotification = (input: RemoteNotification): NewNotification => ({
  accountId: input.accountId,
  fromAccountId: RemoteAccountId.encode(input.actorUri),
  fromActorUri: input.actorUri,
  kind: input.kind,
  ...(input.statusId ? { statusId: input.statusId } : {}),
  ...(input.targetAccountId ? { targetAccountId: input.targetAccountId } : {}),
});

export const notifyFromRemote = (
  env: Env,
  input: RemoteNotification,
  mentionedPost?: MentionedPost,
): Promise<Result<void, RepositoryError>> =>
  notifyAccount(env, remoteNotification(input), mentionedPost);

/**
 * {@link notifyAccount}, unless the account already holds a notification of
 * this kind from this sender about this status, created at `since` or later
 * (at any time by default). Work that is applied again after a failure (a
 * redelivered activity, a retried job) calls this, so what it repeats
 * notifies nobody twice, also when another run of the same work repeats it
 * at the same moment: the check and the insert are one statement
 * (`insertNotificationOnce`), and only the run that inserted holds,
 * publishes and pushes the notification. A notification the first attempt
 * dropped (a block, a mute, the policy) left no row, and is screened again.
 */
export const notifyAccountOnce = (
  env: Env,
  input: NewNotification & Readonly<{ statusId: string }>,
  since?: string,
  mentionedPost?: MentionedPost,
): Promise<Result<void, RepositoryError>> =>
  deliverNotification(
    {
      ...notifyContracts(env),
      insertNotification: (notification, groupKey) =>
        insertNotificationOnce(env.DB, notification, groupKey, since),
    },
    input,
    mentionedPost,
  );

/** {@link notifyAccountOnce} for a notification from a remote actor. */
export const notifyFromRemoteOnce = (
  env: Env,
  input: RemoteNotification & Readonly<{ statusId: string }>,
  since?: string,
  mentionedPost?: MentionedPost,
): Promise<Result<void, RepositoryError>> =>
  notifyAccountOnce(
    env,
    { ...remoteNotification(input), statusId: input.statusId },
    since,
    mentionedPost,
  );
