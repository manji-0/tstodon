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
import type { BesideWrites, RepositoryError } from "./d1";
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
  notificationInsert,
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
 * What becomes of a notification: ignored outright, dropped by the policy or
 * a muted conversation, or recorded, delivered or held back as a request.
 */
export type NotificationVerdict =
  | Readonly<{ kind: "Ignored" }>
  | Readonly<{ kind: "Dropped" }>
  | Readonly<{
      kind: "Recorded";
      disposition: Exclude<NotificationPolicyAction, "drop">;
      groupKey: string | undefined;
    }>;

/**
 * Record a notification as the recipient's policy decides: delivered, held
 * back as a request, or dropped outright ({@link judgeNotification}).
 */
export const deliverNotification = async (
  contracts: NotifyContracts,
  input: NewNotification,
  mentionedPost?: MentionedPost,
): Promise<Result<void, RepositoryError>> =>
  applyVerdict(contracts, input, await judgeNotification(contracts, input, mentionedPost));

/**
 * Decide a notification, reading only. As Mastodon's NotifyService, the
 * sender is screened first: a suspended recipient is notified of nothing,
 * nothing of any kind comes from the recipient itself or a sender it
 * silenced, and a staff mention skips every filter. A mention also needs its
 * post (`mentionedPost`) to be screened as Mastodon's `blocked_mention?`.
 * The non-filterable kinds then bypass the policy. Everything is read at
 * once, so the checks share their D1 rounds; the order decides.
 */
export const judgeNotification = async (
  contracts: NotifyContracts,
  input: NewNotification,
  mentionedPost?: MentionedPost,
): Promise<Result<NotificationVerdict, RepositoryError>> => {
  const [screening, disposition, groupKey] = await Promise.all([
    contracts.screenSender(input, mentionedPost),
    screenedDisposition(contracts, input),
    groupKeyOf(contracts, input),
  ]);
  if (screening.isErr()) {
    return err(screening.error);
  }
  switch (screening.value.kind) {
    case "Drop":
      return ok({ kind: "Ignored" });
    case "Bypass":
      return verdictOf("accept", groupKey);
    case "Screen":
      return disposition.andThen((action) => verdictOf(action, groupKey));
    default:
      return assertNever(screening.value);
  }
};

const verdictOf = (
  disposition: NotificationPolicyAction,
  groupKey: Result<string | undefined, RepositoryError>,
): Result<NotificationVerdict, RepositoryError> => {
  switch (disposition) {
    case "drop":
      return ok({ kind: "Dropped" });
    case "filter":
      // A notification the policy holds (`filtered?`) has no group.
      return ok({ kind: "Recorded", disposition, groupKey: undefined });
    case "accept":
      return groupKey.map((key) => ({ kind: "Recorded", disposition, groupKey: key }));
    default:
      return assertNever(disposition);
  }
};

/** What the policy and the muted conversations make of a notification whose sender passes. */
const screenedDisposition = async (
  contracts: NotifyContracts,
  input: NewNotification,
): Promise<Result<NotificationPolicyAction, RepositoryError>> => {
  const [disposition, muted] = await Promise.all([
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
  ]);
  if (disposition.isErr() || disposition.value === "drop") {
    return disposition;
  }
  // As Mastodon's NotifyService: nothing about a status in a conversation the
  // recipient muted, so the list, groups, unread count, and push all agree.
  return muted.map((ids) =>
    input.statusId && ids.has(input.statusId) ? "drop" : disposition.value,
  );
};

const applyVerdict = async (
  contracts: NotifyContracts,
  input: NewNotification,
  verdict: Result<NotificationVerdict, RepositoryError>,
): Promise<Result<void, RepositoryError>> => {
  if (verdict.isErr()) {
    return err(verdict.error);
  }
  switch (verdict.value.kind) {
    case "Ignored":
      return ok(undefined);
    case "Dropped":
      return dropped(contracts, input);
    case "Recorded":
      return recordNotification(
        contracts,
        input,
        verdict.value.disposition,
        verdict.value.groupKey,
      );
    default:
      return assertNever(verdict.value);
  }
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
  groupKey: string | undefined,
): Promise<Result<void, RepositoryError>> => {
  const inserted = await contracts.insertNotification(input, groupKey);
  if (inserted.isErr()) {
    return err(inserted.error);
  }
  // Already recorded: whoever inserted it holds, publishes and pushes it.
  if (inserted.value === undefined) {
    return ok(undefined);
  }
  return announceRecorded(contracts, input, disposition, inserted.value);
};

/** Hold a notification just recorded as a request, or publish it. */
const announceRecorded = async (
  contracts: NotifyContracts,
  input: NewNotification,
  disposition: Exclude<NotificationPolicyAction, "drop">,
  notificationId: string,
): Promise<Result<void, RepositoryError>> => {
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

/** A notification already decided, for {@link recordJudged} or {@link judgedWrites}. */
export type JudgedNotification = Readonly<{
  input: NewNotification;
  verdict: Result<NotificationVerdict, RepositoryError>;
}>;

/**
 * Decide a notification ahead of recording it. Beside the write it tells of
 * only when that changes none of the checks: a new status does (its thread,
 * its mentions), a new follow does not, as the policy counts a follower only
 * after three days.
 */
export const judgeAhead = async (
  env: Env,
  input: NewNotification,
  mentionedPost?: MentionedPost,
): Promise<JudgedNotification> => ({
  input,
  verdict: await judgeNotification(notifyContracts(env), input, mentionedPost),
});

export const recordJudged = (
  env: Env,
  { input, verdict }: JudgedNotification,
): Promise<Result<void, RepositoryError>> => applyVerdict(notifyContracts(env), input, verdict);

/**
 * What recording `judged` writes, to go in the batch of a write that follows.
 * When that batch fails, each is recorded on its own instead, once: a batch
 * whose answer was lost may have stored it. A notification that cannot be
 * recorded is lost, as it is for the callers that ignore {@link recordJudged}.
 */
export const judgedWrites = (env: Env, judged: ReadonlyArray<JudgedNotification>): BesideWrites => {
  const contracts = notifyContracts(env);
  const inserts = judged.flatMap(({ input, verdict }) =>
    verdict.isOk() && verdict.value.kind === "Recorded"
      ? [
          {
            input,
            disposition: verdict.value.disposition,
            ...notificationInsert(env.DB, input, verdict.value.groupKey),
          },
        ]
      : [],
  );
  const recorded = new Set(inserts.map(({ input }) => input));
  return {
    statements: inserts.map(({ statement }) => statement),
    settle: async (stored) => {
      if (stored) {
        for (const { input, disposition, id } of inserts) {
          await announceRecorded(contracts, input, disposition, id);
        }
      }
      for (const { input, verdict } of judged) {
        if (!stored || !recorded.has(input)) {
          await applyVerdict(recordingOnce(env, contracts), input, verdict);
        }
      }
    },
  };
};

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

const followNotification = (
  followerId: string,
  targetId: string,
  follow: LocalFollow,
): NewNotification => ({
  accountId: targetId,
  fromAccountId: followerId,
  kind: LocalFollow.notificationKind(follow),
});

/** Notify the target of a follow `followAccount` created; following again does not notify. */
export const notifyNewFollow = async (
  env: Env,
  followerId: string,
  targetId: string,
  written: FollowWrite,
): Promise<Result<void, RepositoryError>> =>
  written.kind === "Created"
    ? notifyAccount(env, followNotification(followerId, targetId, written.follow))
    : ok(undefined);

/** What a target hears of a follow about to be made, decided ahead ({@link judgeAhead}). */
export const judgeNewFollow = (
  env: Env,
  followerId: string,
  target: Readonly<{ id: string; locked: boolean }>,
): Promise<JudgedNotification> =>
  judgeAhead(env, followNotification(followerId, target.id, LocalFollow.initial(target.locked)));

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
  const actorUri = notification.fromActorUri;
  const [recipient, blocked, muted, blockedBySender, staff, involved, domainBlocked] =
    await Promise.all([
      localAccountPresentations(db, [recipientId]),
      findBlock(db, recipientId, sender),
      findActiveMute(db, recipientId, sender),
      findRemoteBlock(db, notification.fromActorUri ?? "", recipientId),
      localMention ? isStaffSender(db, notification.fromAccountId, recipientId) : ok(false),
      notification.kind === "mention" && mentionedPost
        ? silencesAnyOf(db, recipientId, mentionedPost.involvedAccounts)
        : ok(false),
      actorUri ? isActorDomainBlocked(db, recipientId, actorUri) : ok(false),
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
  if (domainBlocked.isErr()) {
    return err(domainBlocked.error);
  }
  if (!actorUri || !domainBlocked.value) {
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

/** `contracts` that record no notification the account already holds since `since`. */
const recordingOnce = (env: Env, contracts: NotifyContracts, since?: string): NotifyContracts => ({
  ...contracts,
  insertNotification: (notification, groupKey) =>
    insertNotificationOnce(env.DB, notification, groupKey, since),
});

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
  deliverNotification(recordingOnce(env, notifyContracts(env), since), input, mentionedPost);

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
