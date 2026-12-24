import type { ApActivityDocumentOf } from "@tstodon/api/activitypub";
import type { ApiStatusJSON } from "@tstodon/api";
import { ApiReblogParamsSchema } from "@tstodon/api";
import {
  type InstanceIdentity,
  type LocalAccount,
  type LocalReblog,
  LocalStatus,
  reblogVisibility,
  StatusId,
  Visibility,
} from "@tstodon/domain";
import { type Context } from "hono";
import { err, ok, type Result } from "neverthrow";
import { StatusAuthors } from "../../account-presentation";
import { afterResponse } from "../../after-response";
import { nowInstant } from "../../clock";
import { findAccountById } from "../../account-store";
import {
  type ActivityObjectRef,
  announceActivity,
  featuredActivity,
  likeActivity,
  localNoteRef,
  undoActivity,
} from "../../activitypub";
import type { RepositoryError } from "../../d1";
import { enqueueLocalActivity } from "../../delivery";
import { synchronizesFollowers } from "../../followers-synchronization";
import {
  type FoundStatus,
  findShownStatusAnywhere,
  findStatusAnywhere,
  foundStatusTarget,
  showsFoundStatus,
} from "../../found-status";
import { startHomeFanOut } from "../../home-fan-out";
import { publishToAccount } from "../../stream-publish";
import { reachesRemoteInboxes } from "../../outbox-job";
import {
  jsonAuthError,
  jsonRepositoryError,
  jsonValidationError,
  queryCursor,
  queryLimit,
  requireFunctionalUser,
  requireUser,
  setPaginationLinks,
  PageSize,
} from "../../http";
import { newEntityId } from "../../ids";
import { ApiRefusal } from "../api-refusal";
import { mastodonStatus } from "../../local-status-documents";
import { mastodonRemoteStatuses } from "../../remote-status-documents";
import { statusDocumentsByIds } from "../../status-documents";

import { assertNever, InstanceLimits, warmSchemas } from "@tstodon/core";
import { federationAllowHosts, parseInstanceIdentity } from "../../runtime-config";
import {
  bookmarkStatus,
  favouriteStatus,
  listBookmarkedTargets,
  listFavouritedTargets,
  unbookmarkStatus,
  unfavouriteStatus,
} from "../../status-interaction-store";
import { type JudgedNotification, judgeAhead, judgedWrites, recordJudged } from "../../notify";
import {
  countPinnedStatuses,
  isStatusPinned,
  pinStatus,
  unpinStatus,
} from "../../status-pin-store";
import {
  deleteReblogOf,
  findLocalReblog,
  findStatusById,
  insertLocalReblog,
} from "../../status-store";
import {
  muteStatusThread,
  resolveThreadRootStatusIds,
  unmuteStatusThread,
} from "../../status-mute-store";
import { readOptionalParams } from "../../request-params";

/** `POST /api/v1/statuses/:id/reblog` — `visibility` is the only parameter. */
const STATUS_PIN_LIMIT = InstanceLimits.account.maxPinnedStatuses;

/**
 * Tell the author's remote followers a public or unlisted note was pinned
 * (`Add`) or unpinned (`Remove`), as Mastodon's pins controller. A
 * followers-only pin is not in the `featured` collection, so it is not
 * announced either. Best effort: the pin is stored either way, and a remote
 * reads the `featured` collection again when it refreshes the actor.
 */
const federateFeatured = async (
  env: Env,
  identity: InstanceIdentity,
  author: LocalAccount,
  note: Readonly<{ id: string; visibility: Visibility }>,
  type: "Add" | "Remove",
): Promise<void> => {
  if (Visibility.isRestricted(note.visibility)) {
    return;
  }
  const statusId = note.id;
  const activity = featuredActivity(type, localNoteRef(identity, author, statusId), newEntityId());
  const enqueued = await enqueueLocalActivity(env, author, type, activity);
  if (enqueued.isErr()) {
    console.error(JSON.stringify({ kind: "PinNotFederated", activity: type, statusId }));
  }
};

const setStatusPinned = async (c: Context<{ Bindings: Env }>, pin: boolean): Promise<Response> => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const user = await requireUser(c);
  if (user.isErr()) {
    return jsonAuthError(c, user.error);
  }
  const found = await findStatusById(c.env.DB, c.req.param("id") ?? "");
  if (found.isErr()) {
    return jsonRepositoryError(c, found.error.message);
  }
  const existing = found.value;
  if (!existing || existing.kind !== "LocalNote" || existing.accountId !== user.value.id) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  if (pin) {
    const already = await isStatusPinned(c.env.DB, user.value.id, existing.id);
    if (already.isErr()) {
      return jsonRepositoryError(c, already.error.message);
    }
    if (!already.value) {
      if (existing.visibility.kind === "Direct") {
        return c.json(
          {
            error: "Posts that are only visible to mentioned users cannot be pinned",
            kind: "PinnedDirectUnsupported",
          },
          422,
        );
      }
      const count = await countPinnedStatuses(c.env.DB, user.value.id);
      if (count.isErr()) {
        return jsonRepositoryError(c, count.error.message);
      }
      if (count.value >= STATUS_PIN_LIMIT) {
        return c.json(
          {
            error: "You have already pinned the maximum number of posts",
            kind: "PinnedLimitReached",
          },
          422,
        );
      }
    }
    const pinned = await pinStatus(c.env.DB, user.value.id, existing.id);
    if (pinned.isErr()) {
      return jsonRepositoryError(c, pinned.error.message);
    }
    if (!already.value) {
      await federateFeatured(c.env, identity.value, user.value, existing, "Add");
    }
  } else {
    const unpinned = await unpinStatus(c.env.DB, user.value.id, existing.id);
    if (unpinned.isErr()) {
      return jsonRepositoryError(c, unpinned.error.message);
    }
    if (unpinned.value) {
      await federateFeatured(c.env, identity.value, user.value, existing, "Remove");
    }
  }
  const latest = await findStatusById(c.env.DB, existing.id);
  if (latest.isErr() || !latest.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  return answerTarget(
    c,
    identity.value,
    { kind: "LocalStatus", status: latest.value },
    user.value.id,
  );
};

export const postV1StatusesByIdPin = (c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/pin">) =>
  setStatusPinned(c, true);
export const postV1StatusesByIdUnpin = (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/unpin">,
) => setStatusPinned(c, false);

const setStatusMuted = async (c: Context<{ Bindings: Env }>, mute: boolean): Promise<Response> => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const user = await requireUser(c);
  if (user.isErr()) {
    return jsonAuthError(c, user.error);
  }
  const found = await findShownStatusAnywhere(c.env, c.req.param("id") ?? "", user.value.id);
  if (found.isErr()) {
    return jsonRepositoryError(c, found.error.message);
  }
  const existing = found.value?.kind === "LocalStatus" ? found.value.status : undefined;
  if (!existing || existing.kind !== "LocalNote") {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  const roots = await resolveThreadRootStatusIds(c.env.DB, [existing]);
  if (roots.isErr()) {
    return jsonRepositoryError(c, roots.error.message);
  }
  const rootId = roots.value.get(existing.id) ?? existing.id;
  if (mute) {
    const muted = await muteStatusThread(c.env.DB, user.value.id, rootId);
    if (muted.isErr()) {
      return jsonRepositoryError(c, muted.error.message);
    }
  } else {
    const unmuted = await unmuteStatusThread(c.env.DB, user.value.id, rootId);
    if (unmuted.isErr()) {
      return jsonRepositoryError(c, unmuted.error.message);
    }
  }
  const latest = await findStatusById(c.env.DB, existing.id);
  if (latest.isErr() || !latest.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  return answerTarget(
    c,
    identity.value,
    { kind: "LocalStatus", status: latest.value },
    user.value.id,
  );
};

export const postV1StatusesByIdMute = (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/mute">,
) => setStatusMuted(c, true);
export const postV1StatusesByIdUnmute = (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/unmute">,
) => setStatusMuted(c, false);

const notFound = (c: Context<{ Bindings: Env }>) =>
  c.json({ error: "Record not found", kind: "NotFound" }, 404);

/**
 * Answer the status an interaction acted on, as the viewer sees it, local or
 * remote alike. The action already decided the viewer may act on it, so an
 * unavailable author's status renders too, its author stripped, as Mastodon's
 * undo actions render it.
 */
const answerTarget = async (
  c: Context<{ Bindings: Env }>,
  identity: InstanceIdentity,
  found: FoundStatus,
  viewerId: string,
  held: ReadonlyArray<FoundStatus> = [],
): Promise<Response> => {
  const document =
    found.kind === "LocalStatus"
      ? await mastodonStatus(c.env, identity, found.status, viewerId, StatusAuthors.any, held)
      : (
          await mastodonRemoteStatuses(c.env, identity, [found.status], viewerId, StatusAuthors.any)
        ).map((documents) => documents[0]);
  if (document.isErr()) {
    return jsonRepositoryError(c, document.error.message);
  }
  return document.value ? c.json(document.value) : notFound(c);
};

/**
 * An undo that withdrew nothing answers only for a status the viewer may be
 * shown, as Mastodon's undo actions do; one that withdrew something answers
 * whoever wrote the status. The refusal, if any.
 */
const refuseUnshownUndo = async (
  c: Context<{ Bindings: Env }>,
  found: FoundStatus,
  viewerId: string,
): Promise<Response | undefined> => {
  const shown = await showsFoundStatus(c.env, found, viewerId);
  if (shown.isErr()) {
    return jsonRepositoryError(c, shown.error.message);
  }
  return shown.value ? undefined : notFound(c);
};

/** How ActivityPub names a status, or nothing when its local author is gone. */
const activityObjectRef = async (
  db: D1Database,
  identity: InstanceIdentity,
  found: FoundStatus,
): Promise<Result<ActivityObjectRef | undefined, RepositoryError>> => {
  if (found.kind === "RemoteStatus") {
    return ok({ uri: found.status.objectUri, authorUri: found.status.actorUri });
  }
  const author = await findAccountById(db, found.status.accountId);
  return author.map((account) => account && localNoteRef(identity, account, found.status.id));
};

/**
 * Deliver a local account's activity about a cached remote status to the
 * remote side. Best effort, as Mastodon's: the interaction is stored either way.
 */
const federateRemoteInteraction = async (
  env: Env,
  account: LocalAccount,
  kind: "Like" | "Undo",
  activity: ApActivityDocumentOf<"Like" | "Undo">,
): Promise<void> => {
  const enqueued = await enqueueLocalActivity(env, account, kind, activity);
  if (enqueued.isErr()) {
    console.error(JSON.stringify({ kind: "InteractionNotFederated", activity: kind }));
  }
};

/**
 * The status an interaction names. An action needs one the viewer may be
 * shown; an undo resolves any, so an old favourite or bookmark can be
 * withdrawn, and {@link refuseUnshownUndo} decides when it withdrew nothing.
 */
const interactionTarget = (
  c: Context<{ Bindings: Env }>,
  viewerId: string,
  action: "do" | "undo",
): Promise<Result<FoundStatus | undefined, RepositoryError>> => {
  const id = c.req.param("id") ?? "";
  return action === "do"
    ? findShownStatusAnywhere(c.env, id, viewerId)
    : findStatusAnywhere(c.env.DB, id);
};

export const postV1StatusesByIdFavourite = async (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/favourite">,
) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const user = await requireFunctionalUser(c);
  if (user.isErr()) {
    return user.error;
  }
  const found = await interactionTarget(c, user.value.id, "do");
  if (found.isErr()) {
    return jsonRepositoryError(c, found.error.message);
  }
  if (!found.value) {
    return notFound(c);
  }
  const target = found.value;
  const [created, judged] = await Promise.all([
    favouriteStatus(c.env.DB, user.value.id, foundStatusTarget(target)),
    judgeForAuthor(c.env, user.value, target, "favourite"),
  ]);
  if (created.isErr()) {
    return jsonRepositoryError(c, created.error.message);
  }
  // The answer only reads, so it renders while the author hears of the favourite.
  const [answer] = await Promise.all([
    answerTarget(c, identity.value, target, user.value.id),
    created.value === undefined
      ? undefined
      : announceFavourite(c.env, identity.value, user.value, target, created.value, judged),
  ]);
  return answer;
};

/**
 * What a local author hears of `account`'s favourite or boost of its status,
 * decided beside storing it. Nothing for a remote author, or its own.
 */
const judgeForAuthor = async (
  env: Env,
  account: LocalAccount,
  target: FoundStatus,
  kind: "favourite" | "reblog",
): Promise<JudgedNotification | undefined> =>
  target.kind === "LocalStatus" && target.status.accountId !== account.id
    ? judgeAhead(env, {
        accountId: target.status.accountId,
        fromAccountId: account.id,
        kind,
        statusId: target.status.id,
      })
    : undefined;

/** Tell the author of `target` of the new favourite `favouriteId`: a notification, or a `Like`. */
const announceFavourite = async (
  env: Env,
  identity: InstanceIdentity,
  account: LocalAccount,
  target: FoundStatus,
  favouriteId: string,
  judged: JudgedNotification | undefined,
): Promise<void> => {
  if (target.kind === "RemoteStatus") {
    const liked = { uri: target.status.objectUri, authorUri: target.status.actorUri };
    await federateRemoteInteraction(
      env,
      account,
      "Like",
      likeActivity(identity, account, favouriteId, liked),
    );
    return;
  }
  if (judged) {
    await recordJudged(env, judged);
  }
};

export const postV1StatusesByIdUnfavourite = async (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/unfavourite">,
) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const user = await requireUser(c);
  if (user.isErr()) {
    return jsonAuthError(c, user.error);
  }
  const found = await interactionTarget(c, user.value.id, "undo");
  if (found.isErr()) {
    return jsonRepositoryError(c, found.error.message);
  }
  if (!found.value) {
    return notFound(c);
  }
  const target = found.value;
  const removed = await unfavouriteStatus(c.env.DB, user.value.id, foundStatusTarget(target));
  if (removed.isErr()) {
    return jsonRepositoryError(c, removed.error.message);
  }
  if (removed.value === undefined) {
    const refused = await refuseUnshownUndo(c, target, user.value.id);
    if (refused) {
      return refused;
    }
  }
  if (removed.value !== undefined && target.kind === "RemoteStatus") {
    const liked = { uri: target.status.objectUri, authorUri: target.status.actorUri };
    await federateRemoteInteraction(
      c.env,
      user.value,
      "Undo",
      undoActivity(likeActivity(identity.value, user.value, removed.value, liked)),
    );
  }
  return answerTarget(c, identity.value, target, user.value.id);
};

/**
 * The status a boost shares: boosting a boost shares the underlying status,
 * as Mastodon does.
 */
const boostedStatus = async (
  db: D1Database,
  found: FoundStatus,
): Promise<Result<FoundStatus | undefined, RepositoryError>> => {
  let target: FoundStatus | undefined = found;
  for (
    let depth = 0;
    target?.kind === "LocalStatus" && target.status.kind === "LocalReblog" && depth < 5;
    depth += 1
  ) {
    const next = await findStatusAnywhere(db, target.status.target.statusId);
    if (next.isErr()) {
      return err(next.error);
    }
    target = next.value;
  }
  return ok(target);
};

/**
 * The visibility a boost of a status with `visibility` starts from, as
 * Mastodon's `StatusPolicy#reblog?`: none for a direct or limited status
 * (`requires_mention?`), or for someone else's followers-only one.
 */
const reblogOrigin = (visibility: Visibility, own: boolean): Visibility | undefined => {
  switch (visibility.kind) {
    case "Public":
    case "Unlisted":
      return visibility;
    case "FollowersOnly":
      return own ? visibility : undefined;
    case "Direct":
    case "Limited":
      return undefined;
    default:
      return assertNever(visibility);
  }
};

/**
 * Mastodon's `StatusPolicy#reblog?`: the visibility the boost starts from
 * ({@link reblogOrigin}), or `undefined` when the status cannot be boosted,
 * which includes one the viewer may not be shown.
 */
const rebloggable = async (
  env: Env,
  target: FoundStatus,
  viewerId: string,
  /** The status the viewer named, whose own check the caller makes. */
  shownStatus: FoundStatus | undefined,
): Promise<Result<Visibility | undefined, RepositoryError>> => {
  if (target.kind === "LocalStatus" && target.status.kind !== "LocalNote") {
    return ok(undefined);
  }
  const own = target.kind === "LocalStatus" && target.status.accountId === viewerId;
  const origin = reblogOrigin(target.status.visibility, own);
  if (origin === undefined) {
    return ok(undefined);
  }
  const shown = target === shownStatus ? ok(true) : await showsFoundStatus(env, target, viewerId);
  return shown.map((isShown) => (isShown ? origin : undefined));
};

/**
 * Store a new boost and tell everyone who hears of it: the boosted local
 * author, followers through the `Announce`, and the booster's own streams and
 * home timelines. Answers the boost as the booster sees it.
 */
const publishBoost = async (
  env: Env,
  identity: InstanceIdentity,
  booster: LocalAccount,
  target: FoundStatus,
  objectRef: ActivityObjectRef,
  reblog: LocalReblog,
): Promise<Result<ApiStatusJSON, ApiRefusal>> => {
  const [inserted, judged, allowHosts] = await Promise.all([
    insertLocalReblog(env.DB, reblog),
    judgeForAuthor(env, booster, target, "reblog"),
    federationAllowHosts(env),
  ]);
  if (inserted.isErr()) {
    return err(ApiRefusal.repository(inserted.error.message));
  }
  // The answer only reads, so it renders while the boost is announced.
  const [document, announced] = await Promise.all([
    mastodonStatus(env, identity, reblog, booster.id, StatusAuthors.any, [target]),
    announceBoost(env, identity, booster, objectRef, reblog, judged, allowHosts),
  ]);
  if (announced.isErr()) {
    return err(announced.error);
  }
  // Stream events and fan-outs wait until the response is ready.
  afterResponse("BoostFanOutFailed", async () => {
    if (document.isOk() && document.value) {
      await publishToAccount(env, booster.id, { kind: "update", payload: document.value });
    }
    await startHomeFanOut(env, {
      event: "update",
      entryId: reblog.id,
      author: { kind: "LocalAccount", accountId: booster.id },
    });
  });
  if (document.isErr()) {
    return err(ApiRefusal.repository(document.error.message));
  }
  return document.value ? ok(document.value) : err(ApiRefusal.notFound);
};

/** Notify the boosted local author and queue the `Announce` to the booster's followers. */
const announceBoost = async (
  env: Env,
  identity: InstanceIdentity,
  booster: LocalAccount,
  objectRef: ActivityObjectRef,
  reblog: LocalReblog,
  judged: JudgedNotification | undefined,
  allowHosts: ReadonlySet<string>,
): Promise<Result<void, ApiRefusal>> => {
  const enqueued = await enqueueLocalActivity(
    env,
    booster,
    "Announce",
    announceActivity(identity, booster, reblog, objectRef),
    {
      synchronizeFollowers: await synchronizesFollowers(env.DB, booster.id, reblog.visibility),
      beside: judged && judgedWrites(env, [judged]),
      allowHosts,
    },
  );
  if (enqueued.isErr()) {
    return err(
      ApiRefusal.repository(
        enqueued.error.kind === "RepositoryError"
          ? enqueued.error.message
          : enqueued.error.kind === "QueueSendFailed"
            ? enqueued.error.message
            : "invalid activity id",
      ),
    );
  }
  return ok(undefined);
};

export const postV1StatusesByIdReblog = async (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/reblog">,
) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const user = await requireFunctionalUser(c);
  if (user.isErr()) {
    return user.error;
  }
  const body = await readOptionalParams(c, ApiReblogParamsSchema);
  if (body.isErr()) {
    return jsonValidationError(c);
  }
  const found = await findStatusAnywhere(c.env.DB, c.req.param("id") ?? "");
  if (found.isErr()) {
    return jsonRepositoryError(c, found.error.message);
  }
  const boosted = found.value ? await boostedStatus(c.env.DB, found.value) : ok(undefined);
  if (boosted.isErr()) {
    return jsonRepositoryError(c, boosted.error.message);
  }
  const target = boosted.value;
  if (!found.value || !target) {
    return notFound(c);
  }
  const boostTarget = foundStatusTarget(target);
  // Independent reads, judged below in the order the checks keep.
  const [shown, allowed, existing, objectRef] = await Promise.all([
    showsFoundStatus(c.env, found.value, user.value.id),
    rebloggable(c.env, target, user.value.id, found.value),
    findLocalReblog(c.env.DB, user.value.id, boostTarget),
    activityObjectRef(c.env.DB, identity.value, target),
  ]);
  if (shown.isErr()) {
    return jsonRepositoryError(c, shown.error.message);
  }
  if (!shown.value) {
    return notFound(c);
  }
  if (allowed.isErr()) {
    return jsonRepositoryError(c, allowed.error.message);
  }
  const origin = allowed.value;
  if (origin === undefined) {
    return notFound(c);
  }
  if (existing.isErr()) {
    return jsonRepositoryError(c, existing.error.message);
  }
  if (existing.value) {
    // Mastodon answers the boost it already has rather than stacking another.
    const document = await findStatusById(c.env.DB, existing.value);
    if (document.isErr() || !document.value) {
      return notFound(c);
    }
    return answerTarget(
      c,
      identity.value,
      { kind: "LocalStatus", status: document.value },
      user.value.id,
      [target],
    );
  }
  const requested = body.value.visibility;
  let requestedVisibility: Visibility | undefined;
  if (requested !== undefined && requested.length > 0) {
    const parsed = Visibility.fromParam(requested);
    // A boost may not be direct or limited (`Status::Visibility` excludes both for reblogs).
    if (parsed.isErr() || Visibility.requiresMention(parsed.value)) {
      return c.json({ error: "Invalid visibility", kind: "Unknown" }, 400);
    }
    requestedVisibility = parsed.value;
  }
  const reblogId = StatusId.parse(newEntityId());
  if (reblogId.isErr()) {
    return jsonRepositoryError(c, "invalid status id");
  }
  const reblog = LocalStatus.reblog(
    reblogId.value,
    user.value.id,
    boostTarget,
    nowInstant(),
    reblogVisibility(origin, requestedVisibility, user.value.defaultPostVisibility),
  );
  if (objectRef.isErr()) {
    return jsonRepositoryError(c, objectRef.error.message);
  }
  if (!objectRef.value) {
    return notFound(c);
  }
  const published = await publishBoost(
    c.env,
    identity.value,
    user.value,
    target,
    objectRef.value,
    reblog,
  );
  return published.isErr() ? ApiRefusal.respond(c, published.error) : c.json(published.value);
};

export const postV1StatusesByIdUnreblog = async (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/unreblog">,
) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const user = await requireUser(c);
  if (user.isErr()) {
    return jsonAuthError(c, user.error);
  }
  const found = await findStatusAnywhere(c.env.DB, c.req.param("id") ?? "");
  if (found.isErr()) {
    return jsonRepositoryError(c, found.error.message);
  }
  if (!found.value) {
    return notFound(c);
  }
  const target = foundStatusTarget(found.value);
  const reblogId = await findLocalReblog(c.env.DB, user.value.id, target);
  if (reblogId.isErr()) {
    return jsonRepositoryError(c, reblogId.error.message);
  }
  if (!reblogId.value) {
    const refused = await refuseUnshownUndo(c, found.value, user.value.id);
    if (refused) {
      return refused;
    }
  }
  if (reblogId.value) {
    // The Undo carries the Announce it withdraws, so build it while the boost exists.
    const [reblog, objectRef] = await Promise.all([
      findStatusById(c.env.DB, reblogId.value),
      activityObjectRef(c.env.DB, identity.value, found.value),
    ]);
    await deleteReblogOf(c.env.DB, user.value.id, target);
    await publishToAccount(c.env, user.value.id, { kind: "delete", statusId: reblogId.value });
    await startHomeFanOut(c.env, {
      event: "delete",
      entryId: reblogId.value,
      author: { kind: "LocalAccount", accountId: user.value.id },
    });
    const undo =
      reblog.isOk() && reblog.value?.kind === "LocalReblog" && objectRef.isOk() && objectRef.value
        ? undoActivity(announceActivity(identity.value, user.value, reblog.value, objectRef.value))
        : undefined;
    if (undo && reachesRemoteInboxes(undo, identity.value.domain)) {
      const enqueued = await enqueueLocalActivity(c.env, user.value, "Undo", undo);
      if (enqueued.isErr()) {
        console.error(
          JSON.stringify({ kind: "UnreblogNotFederated", statusId: found.value.status.id }),
        );
      }
    }
  }
  return answerTarget(c, identity.value, found.value, user.value.id);
};

const setBookmarked = async (c: Context<{ Bindings: Env }>, bookmark: boolean) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const user = await requireUser(c);
  if (user.isErr()) {
    return jsonAuthError(c, user.error);
  }
  const found = await interactionTarget(c, user.value.id, bookmark ? "do" : "undo");
  if (found.isErr()) {
    return jsonRepositoryError(c, found.error.message);
  }
  if (!found.value) {
    return notFound(c);
  }
  const target = foundStatusTarget(found.value);
  if (bookmark) {
    const saved = await bookmarkStatus(c.env.DB, user.value.id, target);
    if (saved.isErr()) {
      return jsonRepositoryError(c, saved.error.message);
    }
  } else {
    const removed = await unbookmarkStatus(c.env.DB, user.value.id, target);
    if (removed.isErr()) {
      return jsonRepositoryError(c, removed.error.message);
    }
    if (removed.value === undefined) {
      const refused = await refuseUnshownUndo(c, found.value, user.value.id);
      if (refused) {
        return refused;
      }
    }
  }
  return answerTarget(c, identity.value, found.value, user.value.id);
};

export const postV1StatusesByIdBookmark = (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/bookmark">,
) => setBookmarked(c, true);

export const postV1StatusesByIdUnbookmark = (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/unbookmark">,
) => setBookmarked(c, false);

/**
 * The viewer's favourites or bookmarks, local and remote statuses alike,
 * newest first, paged by the favourite or bookmark row id as Mastodon's.
 */
const engagedStatuses = async (
  c: Context<{ Bindings: Env }>,
  list: typeof listFavouritedTargets,
) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const user = await requireUser(c);
  if (user.isErr()) {
    return jsonAuthError(c, user.error);
  }
  const limit = queryLimit(c, PageSize.statuses);
  const targets = await list(c.env.DB, user.value.id, limit, queryCursor(c));
  if (targets.isErr()) {
    return jsonRepositoryError(c, targets.error.message);
  }
  const ids = targets.value.map((engaged) => engaged.target.statusId);
  setPaginationLinks(
    c,
    targets.value.map((engaged) => engaged.id),
    limit,
  );
  const documents = await statusDocumentsByIds(c.env, identity.value, ids, user.value.id);
  if (documents.isErr()) {
    return jsonRepositoryError(c, documents.error.message);
  }
  return c.json(ids.flatMap((id) => documents.value.get(id) ?? []));
};

export const getV1Favourites = (c: Context<{ Bindings: Env }, "/api/v1/favourites">) =>
  engagedStatuses(c, listFavouritedTargets);

export const getV1Bookmarks = (c: Context<{ Bindings: Env }, "/api/v1/bookmarks">) =>
  engagedStatuses(c, listBookmarkedTargets);

/**
 * Translation has no backend in this deployment, so an eligible status answers
 * 503 the same way Mastodon does when the translation request fails. Statuses
 * that Mastodon would not translate (private mentions and followers-only posts)
 * are refused with 403 before that.
 */

// Module-init compile so Workers startup `new Function` installs fast paths before requests.
warmSchemas([ApiReblogParamsSchema]);
