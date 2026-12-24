import {
  AccountPresentation,
  type LocalStatusValue,
  type RemoteStatusValue,
  StatusTarget,
  type StatusTargetValue,
} from "@tstodon/domain";
import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import { StandingColumn } from "./account-moderation-store";
import { availableAccountIds } from "./account-presentation";
import { type RepositoryError, runD1 } from "./d1";
import { findStatusAuthorAccess } from "./db/queries/statuses";
import { RemoteAccountId } from "./remote-account-id";
import { findRemoteStatusById } from "./remote-status-store";
import { findStatusById } from "./status-store";
import { queryTyped } from "./typed-sql";
import { canViewRemoteStatus, canViewStatus, viewableStatusIds } from "./visibility-guard";

/** A status found by id: a local one, or a cached remote one. */
export type FoundStatus =
  | Readonly<{ kind: "LocalStatus"; status: LocalStatusValue }>
  | Readonly<{ kind: "RemoteStatus"; status: RemoteStatusValue }>;

/** The local or cached remote status with this id; ids are shared, so at most one matches. */
export const findStatusAnywhere = async (
  db: D1Database,
  id: string,
): Promise<Result<FoundStatus | undefined, RepositoryError>> => {
  const [local, remote] = await Promise.all([findStatusById(db, id), findRemoteStatusById(db, id)]);
  if (local.isErr()) {
    return err(local.error);
  }
  if (local.value) {
    return ok({ kind: "LocalStatus", status: local.value });
  }
  return remote.map((status) => status && { kind: "RemoteStatus", status });
};

export const canViewFoundStatus = (
  db: D1Database,
  found: FoundStatus,
  viewerId: string | undefined,
): Promise<boolean> =>
  found.kind === "LocalStatus"
    ? canViewStatus(db, found.status, viewerId)
    : canViewRemoteStatus(db, found.status, viewerId);

/**
 * Mastodon's `StatusPolicy#show?`: the status's author is available and the
 * viewer may see the status.
 */
export const showsFoundStatus = async (
  env: Env,
  found: FoundStatus,
  viewerId: string | undefined,
): Promise<Result<boolean, RepositoryError>> => {
  const authorId =
    found.kind === "LocalStatus"
      ? found.status.accountId
      : RemoteAccountId.encode(found.status.actorUri);
  const [available, visible] = await Promise.all([
    availableAccountIds(env, [authorId]),
    canViewFoundStatus(env.DB, found, viewerId),
  ]);
  return available.map((ids) => ids.has(authorId) && visible);
};

const AuthorAccessRow = z.object({
  account_id: z.string(),
  moderation: StandingColumn,
  blocks_viewer: z.number(),
});

/**
 * {@link showsFoundStatus} for a local status, from its author as read by the
 * status's id; `undefined` when that read did not find the author.
 */
const showsWithAuthor = async (
  db: D1Database,
  status: LocalStatusValue,
  viewerId: string | undefined,
  author: z.infer<typeof AuthorAccessRow> | undefined,
): Promise<boolean | undefined> => {
  if (author?.account_id !== status.accountId) {
    return undefined;
  }
  if (!AccountPresentation.available(AccountPresentation.ofLocal(author.moderation))) {
    return false;
  }
  const blockers = new Set(author.blocks_viewer === 0 ? [] : [author.account_id]);
  return (await viewableStatusIds(db, [status], [], viewerId, blockers)).has(status.id);
};

/**
 * The local or cached remote status with this id, when {@link showsFoundStatus}.
 * A local status's author is read with it, by the status's id, so a public
 * one takes a single D1 round.
 */
export const findShownStatusAnywhere = async (
  env: Env,
  id: string,
  viewerId: string | undefined,
): Promise<Result<FoundStatus | undefined, RepositoryError>> => {
  const [found, authors] = await Promise.all([
    findStatusAnywhere(env.DB, id),
    runD1(() => queryTyped(env.DB, findStatusAuthorAccess(id, viewerId ?? ""), AuthorAccessRow)),
  ]);
  if (found.isErr() || !found.value) {
    return found;
  }
  const status = found.value;
  const known =
    status.kind === "LocalStatus" && authors.isOk()
      ? await showsWithAuthor(env.DB, status.status, viewerId, authors.value[0])
      : undefined;
  const shown = known === undefined ? await showsFoundStatus(env, status, viewerId) : ok(known);
  return shown.map((isShown) => (isShown ? status : undefined));
};

export const foundStatusTarget = (found: FoundStatus): StatusTargetValue =>
  found.kind === "LocalStatus"
    ? StatusTarget.local(found.status.id)
    : StatusTarget.remote(found.status.id);
