import { z } from "zod";
import type { Statement } from "./db/builder";
import { RemoteActorModeration } from "@tstodon/domain";
import { err, type Result } from "neverthrow";
import { nowIso } from "./clock";
import { jsonStringArray, runD1, type RepositoryError } from "./d1";
import { listDomainBlockLimits } from "./domain-block-limits";
import {
  deleteRemoteActorModeration as deleteRemoteActorModerationSql,
  findRemoteActorModeration as findRemoteActorModerationSql,
  listRemoteActorModerations as listRemoteActorModerationsSql,
  upsertRemoteActorModeration as upsertRemoteActorModerationSql,
} from "./db/queries/remote-actor-moderation";
import { queryTyped, runTyped } from "./typed-sql";

const ModerationColumnsSchema = z.object({
  moderation: z.string().nullable(),
  sensitized: z.number(),
});

const ActorModerationRowSchema = ModerationColumnsSchema.extend({ actor_uri: z.string() });

type ModerationColumns = z.infer<typeof ModerationColumnsSchema>;

/** The columns hold only values this store writes; anything else reads as the default. */
const moderationOf = (row: ModerationColumns): RemoteActorModeration => ({
  standing:
    row.moderation === "Silenced"
      ? { kind: "Silenced" }
      : row.moderation === "Suspended"
        ? { kind: "Suspended" }
        : { kind: "InGoodStanding" },
  sensitized: row.sensitized !== 0,
});

export const getRemoteActorModeration = async (
  db: D1Database,
  actorUri: string,
): Promise<Result<RemoteActorModeration, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(
      db,
      findRemoteActorModerationSql(actorUri),
      ModerationColumnsSchema,
    );
    return rows[0] ? moderationOf(rows[0]) : RemoteActorModeration.inGoodStanding;
  });

/**
 * Mastodon's `silenced?` of a remote account: an admin silenced the actor,
 * or a domain block silences its domain.
 */
export const isRemoteActorSilenced = async (
  db: D1Database,
  actorUri: string,
): Promise<Result<boolean, RepositoryError>> => {
  const [own, domain] = await Promise.all([
    getRemoteActorModeration(db, actorUri),
    listDomainBlockLimits(db, [actorUri]),
  ]);
  if (own.isErr()) {
    return err(own.error);
  }
  return domain.map(
    (limits) =>
      RemoteActorModeration.adminFlags(
        own.value,
        limits.get(actorUri) ?? { silenced: false, suspended: false },
      ).silenced,
  );
};

/** Actors in the default state are absent from the map. */
export const listRemoteActorModerations = async (
  db: D1Database,
  actorUris: ReadonlyArray<string>,
): Promise<Result<ReadonlyMap<string, RemoteActorModeration>, RepositoryError>> =>
  runD1(async () => {
    const unique = [...new Set(actorUris)];
    if (unique.length === 0) {
      return new Map();
    }
    const rows = await queryTyped(
      db,
      listRemoteActorModerationsSql(jsonStringArray(unique)),
      ActorModerationRowSchema,
    );
    return new Map(rows.map((row) => [row.actor_uri, moderationOf(row)]));
  });

/** The statement that stores an actor's moderation; the default state keeps no row. */
export const remoteActorModerationSql = (
  actorUri: string,
  moderation: RemoteActorModeration,
): Statement =>
  RemoteActorModeration.isDefault(moderation)
    ? deleteRemoteActorModerationSql(actorUri)
    : upsertRemoteActorModerationSql(
        actorUri,
        moderation.standing.kind === "InGoodStanding" ? null : moderation.standing.kind,
        moderation.sensitized ? 1 : 0,
        nowIso(),
      );

/** Store an actor's moderation; the default state keeps no row. */
export const setRemoteActorModeration = async (
  db: D1Database,
  actorUri: string,
  moderation: RemoteActorModeration,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await runTyped(db, remoteActorModerationSql(actorUri, moderation));
  });
