import type { ApiStatusJSON } from "@tstodon/api";
import type { Context } from "hono";
import {
  type InstanceIdentity,
  type LocalStatus as LocalStatusValue,
  type ThreadStatus,
} from "@tstodon/domain";
import { authenticate } from "../../auth";
import { threadDocuments } from "../../status-documents";
import {
  listThreadAncestors,
  listThreadDescendants,
  promoteSelfReplies,
} from "../../thread-context";
import { permittedStatusIds } from "../../status-filter";
import { jsonAuthError, jsonRepositoryError, requireUser } from "../../http";
import { mastodonRemoteStatuses } from "../../remote-status-documents";
import { mastodonStatuses } from "../../local-status-documents";
import { parseInstanceIdentity } from "../../runtime-config";
import { err, ok, type Result } from "neverthrow";
import type { RepositoryError } from "../../d1";
import { findRemoteStatusesByIds } from "../../remote-status-store";
import { findThreadRefresh, requestRemoteThreadBackfill } from "../../remote-thread-backfill";
import { requestQuoteRefresh } from "../../quote-retry-queue";
import { ContextLimits, findStatusById, findStatusesByIds } from "../../status-store";
import { canViewRemoteBoost } from "../../visibility-guard";
import { findRemoteBoostById } from "../../remote-boost-store";
import { remoteBoostDocuments } from "../../remote-boost-documents";
import { documentsById } from "../../documents-by-id";
import {
  canViewFoundStatus,
  findStatusAnywhere,
  type FoundStatus,
  showsFoundStatus,
} from "../../found-status";
import { contextAsyncRefreshHeader } from "../async-refreshes";

/** A remote actor's boost, fetched by its id as Mastodon allows for reblogs. */
const visibleRemoteBoostDocument = async (
  env: Env,
  identity: InstanceIdentity,
  id: string,
  viewerId: string | undefined,
): Promise<Result<ApiStatusJSON | null, RepositoryError>> => {
  const boost = await findRemoteBoostById(env.DB, id);
  if (boost.isErr()) {
    return err(boost.error);
  }
  if (!boost.value || !(await canViewRemoteBoost(env.DB, boost.value, viewerId))) {
    return ok(null);
  }
  const documents = await remoteBoostDocuments(env, identity, [boost.value], viewerId);
  return documents.map((rendered) => rendered[0] ?? null);
};

/**
 * `found` as the viewer sees it, or null when it may not. The answer renders
 * beside the check, not after it: a status asked for by id is rarely refused.
 */
const visibleStatusDocument = async (
  env: Env,
  identity: InstanceIdentity,
  found: FoundStatus,
  viewerId: string | undefined,
): Promise<Result<ApiStatusJSON | null, RepositoryError>> => {
  const [visible, rendered] = await Promise.all([
    canViewFoundStatus(env.DB, found, viewerId),
    found.kind === "LocalStatus"
      ? mastodonStatuses(env, identity, [found.status], viewerId)
      : mastodonRemoteStatuses(env, identity, [found.status], viewerId),
  ]);
  return visible ? rendered.map((documents) => documents[0] ?? null) : ok(null);
};

/** Mastodon caps `GET /api/v1/statuses?id[]=` at 20 ids. */
const MULTIPLE_STATUSES_LIMIT = 20;

export const getV1Statuses = async (c: Context<{ Bindings: Env }, "/api/v1/statuses">) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const auth = await authenticate(c.req.raw, c.env);
  if (auth.isErr()) {
    return jsonAuthError(c, auth.error);
  }
  const viewerId = auth.value.kind === "Account" ? auth.value.account.id : undefined;
  const url = new URL(c.req.url);
  const ids = [
    ...new Set(
      [...url.searchParams.getAll("id[]"), ...url.searchParams.getAll("id")].filter(
        (id) => id.length > 0,
      ),
    ),
  ].slice(0, MULTIPLE_STATUSES_LIMIT);
  // Local and remote statuses each load in one query; missing or hidden ones
  // are left out rather than failing the batch.
  const [locals, remotes] = await Promise.all([
    findStatusesByIds(c.env.DB, ids),
    findRemoteStatusesByIds(c.env.DB, ids),
  ]);
  if (locals.isErr()) {
    return jsonRepositoryError(c, locals.error.message);
  }
  if (remotes.isErr()) {
    return jsonRepositoryError(c, remotes.error.message);
  }
  const permitted = await permittedStatusIds(
    c.env.DB,
    [
      ...[...locals.value.values()].map((status): ThreadStatus => ({ kind: "Local", status })),
      ...[...remotes.value.values()].map((status): ThreadStatus => ({ kind: "Remote", status })),
    ],
    viewerId,
  );
  const visibleLocals = [...locals.value.values()].filter((status) => permitted.has(status.id));
  const visibleRemotes = [...remotes.value.values()].filter((status) => permitted.has(status.id));
  const [localDocuments, remoteDocuments] = await Promise.all([
    mastodonStatuses(c.env, identity.value, visibleLocals, viewerId),
    mastodonRemoteStatuses(c.env, identity.value, visibleRemotes, viewerId),
  ]);
  if (localDocuments.isErr()) {
    return jsonRepositoryError(c, localDocuments.error.message);
  }
  if (remoteDocuments.isErr()) {
    return jsonRepositoryError(c, remoteDocuments.error.message);
  }
  const documents = documentsById([...localDocuments.value, ...remoteDocuments.value]);
  return c.json(ids.flatMap((id) => documents.get(id) ?? []));
};

export const getV1StatusesById = async (c: Context<{ Bindings: Env }, "/api/v1/statuses/:id">) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const auth = await authenticate(c.req.raw, c.env);
  if (auth.isErr()) {
    return jsonAuthError(c, auth.error);
  }
  const id = c.req.param("id");
  const found = await findStatusAnywhere(c.env.DB, id);
  if (found.isErr()) {
    return jsonRepositoryError(c, found.error.message);
  }
  const viewerId = auth.value.kind === "Account" ? auth.value.account.id : undefined;
  const document = await (found.value
    ? visibleStatusDocument(c.env, identity.value, found.value, viewerId)
    : visibleRemoteBoostDocument(c.env, identity.value, id, viewerId));
  if (document.isErr()) {
    return jsonRepositoryError(c, document.error.message);
  }
  if (!document.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  // As Mastodon's `show`, a stale quote's stamp is checked again, off the request path.
  if (document.value.quote !== null) {
    await requestQuoteRefresh(c.env, id);
  }
  return c.json(document.value);
};

export const getV1StatusesByIdContext = async (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/context">,
) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const auth = await authenticate(c.req.raw, c.env);
  if (auth.isErr()) {
    return jsonAuthError(c, auth.error);
  }
  const viewerId = auth.value.kind === "Account" ? auth.value.account.id : undefined;
  // The thread of a local status or a cached remote one, across both.
  const found = await findStatusAnywhere(c.env.DB, c.req.param("id"));
  if (found.isErr()) {
    return jsonRepositoryError(c, found.error.message);
  }
  if (!found.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  const start: ThreadStatus =
    found.value.kind === "LocalStatus"
      ? { kind: "Local", status: found.value.status }
      : { kind: "Remote", status: found.value.status };
  const limits = viewerId ? ContextLimits.authenticated : ContextLimits.anonymous;
  // The thread loads beside the check of the status it is asked under.
  const [shown, ancestors, descendants] = await Promise.all([
    showsFoundStatus(c.env, found.value, viewerId),
    listThreadAncestors(c.env.DB, identity.value, start, limits.ancestors),
    listThreadDescendants(c.env.DB, identity.value, start, limits.descendants, limits.depth),
  ]);
  if (shown.isErr()) {
    return jsonRepositoryError(c, shown.error.message);
  }
  if (!shown.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  // As Mastodon, only a signed-in reader starts a fetch, and any reader is told of a running one.
  const refresh =
    start.kind !== "Remote"
      ? undefined
      : viewerId
        ? await requestRemoteThreadBackfill(c.env, start.status)
        : (await findThreadRefresh(c.env.DB, start.status.id)).unwrapOr(undefined);
  if (ancestors.isErr()) {
    return jsonRepositoryError(c, ancestors.error.message);
  }
  if (descendants.isErr()) {
    return jsonRepositoryError(c, descendants.error.message);
  }
  // As Mastodon, each level is limited first, then filtered for the viewer.
  const visible = await permittedStatusIds(
    c.env.DB,
    [...ancestors.value, ...descendants.value.map((reply) => reply.node)],
    viewerId,
  );
  const visibleAncestors = ancestors.value.filter((node) => visible.has(node.status.id));
  const visibleDescendants = promoteSelfReplies(
    descendants.value.filter((reply) => visible.has(reply.node.status.id)),
  ).map((reply) => reply.node);
  const documents = await threadDocuments(
    c.env,
    identity.value,
    [...visibleAncestors, ...visibleDescendants],
    viewerId,
  );
  if (documents.isErr()) {
    return jsonRepositoryError(c, documents.error.message);
  }
  const render = (nodes: ReadonlyArray<ThreadStatus>) =>
    nodes.flatMap((node) => documents.value.get(node.status.id) ?? []);
  const asyncRefresh = contextAsyncRefreshHeader(start.status.id, refresh);
  if (asyncRefresh) {
    c.header("Mastodon-Async-Refresh", asyncRefresh);
  }
  return c.json({
    ancestors: render(visibleAncestors),
    descendants: render(visibleDescendants),
  });
};

export const postV1StatusesByIdTranslate = async (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/translate">,
) => {
  const user = await requireUser(c);
  if (user.isErr()) {
    return jsonAuthError(c, user.error);
  }
  const status = await findStatusById(c.env.DB, c.req.param("id") ?? "");
  if (status.isErr()) {
    return jsonRepositoryError(c, status.error.message);
  }
  if (!status.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  let translatable: LocalStatusValue | undefined;
  if (status.value.kind === "LocalNote") {
    translatable = status.value;
  } else {
    const target = await findStatusById(c.env.DB, status.value.target.statusId);
    if (target.isErr()) {
      return jsonRepositoryError(c, target.error.message);
    }
    translatable = target.value;
  }
  const visibility = translatable?.kind === "LocalNote" ? translatable.visibility.kind : undefined;
  if (visibility !== "Public" && visibility !== "Unlisted") {
    return c.json({ error: "This action is not allowed", kind: "Forbidden" }, 403);
  }
  // No translation provider is configured: Mastodon's TranslationsController
  // maps `NotConfiguredError` to 404.
  return c.json({ error: "Record not found", kind: "NotFound" }, 404);
};
