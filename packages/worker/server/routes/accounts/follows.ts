import type { Context } from "hono";
import { ok } from "neverthrow";
import { assertNever, warmSchemas } from "@tstodon/core";
import type { LocalAccount } from "@tstodon/domain";
import { findAccountByIdOrUsername } from "../../account-store";
import {
  jsonAuthError,
  jsonRepositoryError,
  jsonValidationError,
  requireFunctionalUser,
  requireUser,
} from "../../http";
import { mastodonRelationship } from "../../relationship-document";
import { findRemoteActorByUri } from "../../remote-actor-store";
import { removeRemoteFollower } from "../../remote-follower";
import { RemoteAccountId } from "../../remote-account-id";
import { parseInstanceIdentity } from "../../runtime-config";
import { followAccount, type FollowOptions, unfollowAccount } from "../../follow-store";
import { relationshipFlags } from "../../relationship-store";
import { judgeNewFollow, recordJudged } from "../../notify";
import { followRemoteActor, unfollowRemoteActor } from "../../outbound-follow";
import { readMergedParams } from "../../request-params";
import { ApiFollowAccountParamsSchema } from "@tstodon/api";

/**
 * Mastodon's follow options: `reblogs`, `notify`, and `languages[]`, from the
 * body (JSON or form) or the query; the body wins where both name one.
 * `undefined` when they do not parse.
 */
const requestedFollowOptions = async (
  c: Context<{ Bindings: Env }>,
): Promise<FollowOptions | undefined> => {
  const params = await readMergedParams(c, ApiFollowAccountParamsSchema);
  if (params.isErr()) {
    return undefined;
  }
  const { reblogs, notify, languages } = params.value;
  const languageValues = (languages ?? [])
    .map((language) => language.trim().toLowerCase())
    .filter((language) => /^[a-z]{2,3}(-[a-z0-9]+)?$/.test(language));
  return {
    ...(reblogs === undefined ? {} : { reblogs }),
    ...(notify === undefined ? {} : { notify }),
    ...(languages === undefined ? {} : { languages: [...new Set(languageValues)] }),
  };
};

/** The cached remote actor an `r_…` account id names, when there is one. */
const remoteTarget = async (db: D1Database, id: string) => {
  const actorUri = RemoteAccountId.decode(id);
  return actorUri.isErr() ? ok(undefined) : findRemoteActorByUri(db, actorUri.value);
};

const followRemote = async (
  c: Context<{ Bindings: Env }>,
  follower: LocalAccount,
  targetId: string,
) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const actor = await remoteTarget(c.env.DB, targetId);
  if (actor.isErr()) {
    return jsonRepositoryError(c, actor.error.message);
  }
  if (!actor.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  const options = await requestedFollowOptions(c);
  if (!options) {
    return jsonValidationError(c);
  }
  const followed = await followRemoteActor(c.env, identity.value, follower, actor.value, options);
  if (followed.isErr()) {
    switch (followed.error.kind) {
      case "RepositoryError":
        return jsonRepositoryError(c, followed.error.message);
      case "Blocked":
      case "DomainBlocked":
        return c.json({ error: "This action is not allowed", kind: followed.error.kind }, 403);
      case "NotFederated":
        return c.json(
          { error: "This instance does not federate with that domain", kind: "Forbidden" },
          403,
        );
      default:
        return assertNever(followed.error);
    }
  }
  const flags = await relationshipFlags(c.env.DB, follower.id, targetId);
  if (flags.isErr()) {
    return jsonRepositoryError(c, flags.error.message);
  }
  return c.json(mastodonRelationship(targetId, flags.value));
};

export const postV1AccountsByIdFollow = async (
  c: Context<{ Bindings: Env }, "/api/v1/accounts/:id/follow">,
) => {
  const user = await requireFunctionalUser(c);
  if (user.isErr()) {
    return user.error;
  }
  const targetId = c.req.param("id") ?? "";
  const target = await findAccountByIdOrUsername(c.env.DB, targetId);
  if (target.isErr()) {
    return jsonRepositoryError(c, target.error.message);
  }
  if (!target.value) {
    return followRemote(c, user.value, targetId);
  }
  if (target.value.id === user.value.id) {
    return c.json({ error: "Cannot follow yourself", kind: "InvalidFollow" }, 400);
  }
  const followOptions = await requestedFollowOptions(c);
  if (!followOptions) {
    return jsonValidationError(c);
  }
  const [followed, judged] = await Promise.all([
    followAccount(c.env.DB, user.value.id, target.value.id, target.value.locked, followOptions),
    judgeNewFollow(c.env, user.value.id, target.value),
  ]);
  if (followed.isErr()) {
    return jsonRepositoryError(c, followed.error.message);
  }
  const [flags] = await Promise.all([
    relationshipFlags(c.env.DB, user.value.id, target.value.id),
    // Following again does not notify.
    followed.value.kind === "Created" ? recordJudged(c.env, judged) : undefined,
  ]);
  if (flags.isErr()) {
    return jsonRepositoryError(c, flags.error.message);
  }
  return c.json(mastodonRelationship(target.value.id, flags.value));
};

const unfollowRemote = async (
  c: Context<{ Bindings: Env }>,
  follower: LocalAccount,
  targetId: string,
) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const actor = await remoteTarget(c.env.DB, targetId);
  if (actor.isErr()) {
    return jsonRepositoryError(c, actor.error.message);
  }
  if (!actor.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  const unfollowed = await unfollowRemoteActor(c.env, identity.value, follower, actor.value);
  if (unfollowed.isErr()) {
    return jsonRepositoryError(c, unfollowed.error.message);
  }
  const flags = await relationshipFlags(c.env.DB, follower.id, targetId);
  if (flags.isErr()) {
    return jsonRepositoryError(c, flags.error.message);
  }
  return c.json(mastodonRelationship(targetId, flags.value));
};

export const postV1AccountsByIdUnfollow = async (
  c: Context<{ Bindings: Env }, "/api/v1/accounts/:id/unfollow">,
) => {
  const user = await requireUser(c);
  if (user.isErr()) {
    return jsonAuthError(c, user.error);
  }
  const targetId = c.req.param("id") ?? "";
  const target = await findAccountByIdOrUsername(c.env.DB, targetId);
  if (target.isErr()) {
    return jsonRepositoryError(c, target.error.message);
  }
  if (!target.value) {
    return unfollowRemote(c, user.value, targetId);
  }
  const unfollowed = await unfollowAccount(c.env.DB, user.value.id, target.value.id);
  if (unfollowed.isErr()) {
    return jsonRepositoryError(c, unfollowed.error.message);
  }
  const flags = await relationshipFlags(c.env.DB, user.value.id, target.value.id);
  if (flags.isErr()) {
    return jsonRepositoryError(c, flags.error.message);
  }
  return c.json(mastodonRelationship(target.value.id, flags.value));
};

export const postV1AccountsByIdRemoveFromFollowers = async (
  c: Context<{ Bindings: Env }, "/api/v1/accounts/:id/remove_from_followers">,
) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const user = await requireUser(c);
  if (user.isErr()) {
    return jsonAuthError(c, user.error);
  }
  const targetId = c.req.param("id") ?? "";

  const local = await findAccountByIdOrUsername(c.env.DB, targetId);
  if (local.isErr()) {
    return jsonRepositoryError(c, local.error.message);
  }
  if (local.value) {
    const removed = await unfollowAccount(c.env.DB, local.value.id, user.value.id);
    if (removed.isErr()) {
      return jsonRepositoryError(c, removed.error.message);
    }
    const flags = await relationshipFlags(c.env.DB, user.value.id, local.value.id);
    if (flags.isErr()) {
      return jsonRepositoryError(c, flags.error.message);
    }
    return c.json(mastodonRelationship(local.value.id, flags.value));
  }

  const actorUri = RemoteAccountId.decode(targetId);
  if (actorUri.isErr()) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  const actor = await findRemoteActorByUri(c.env.DB, actorUri.value);
  if (actor.isErr()) {
    return jsonRepositoryError(c, actor.error.message);
  }
  if (!actor.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  const removed = await removeRemoteFollower(c.env, identity.value, user.value, actor.value);
  if (removed.isErr()) {
    return jsonRepositoryError(c, removed.error.message);
  }
  if (!removed.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  const flags = await relationshipFlags(c.env.DB, user.value.id, targetId);
  if (flags.isErr()) {
    return jsonRepositoryError(c, flags.error.message);
  }
  return c.json(mastodonRelationship(targetId, flags.value));
};

// Module-init compile so Workers startup `new Function` installs fast paths before requests.
warmSchemas([ApiFollowAccountParamsSchema]);
