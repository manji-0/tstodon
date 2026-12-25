import { type SQL, sql } from "drizzle-orm";
import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import { parseRows, type RepositoryError, runD1 } from "./d1";
import { newEntityId } from "./ids";
import { nowIso } from "./clock";
import { type MaxIdCursor, idCursorFragment } from "./id-cursor";
import { RemoteAccountId } from "./remote-account-id";
import { CountedRow, d1PrepareTyped, queryTyped, runTyped } from "./typed-sql";
import {
  deleteBlock as deleteBlockSql,
  findBlock as findBlockSql,
  findSilencingOfAnyJson as findSilencingOfAnyJsonSql,
  upsertBlock as upsertBlockSql,
} from "./db/queries/blocks";
import {
  deleteMute as deleteMuteSql,
  findActiveMute as findActiveMuteSql,
  upsertMute as upsertMuteSql,
} from "./db/queries/mutes";

const IdRow = z.object({ id: z.string() });
const UriRow = z.object({ uri: z.string() });
const TargetActorUriRow = z.object({ target_actor_uri: z.string() });
const NotificationsRow = z.object({ notifications: z.union([z.number(), z.bigint()]) });

export type BlockedAccount = Readonly<{
  id: string;
  accountId: string;
  targetActorUri: string;
  createdAt: string;
}>;

export type MutedAccount = Readonly<{
  id: string;
  accountId: string;
  targetActorUri: string;
  notifications: boolean;
  expiresAt: string | null;
  createdAt: string;
}>;

/**
 * Write the `blocks` row and answer its id, the one an existing block keeps.
 * This is the row alone: `blockAccountTarget` also severs the follows and
 * federates the block.
 */
export const blockAccount = async (
  db: D1Database,
  blockerAccountId: string,
  targetAccountId: string | null,
  targetActorUri: string,
): Promise<Result<string, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(
      db,
      upsertBlockSql(newEntityId(), blockerAccountId, targetAccountId, targetActorUri, nowIso()),
      IdRow,
    );
    const id = rows[0]?.id;
    if (id === undefined) {
      throw new Error("block upsert returned no row");
    }
    return id;
  });

/** Delete the `blocks` row and answer its id; `undefined` when there was none. */
export const unblockAccount = async (
  db: D1Database,
  blockerAccountId: string,
  targetActorUri: string,
): Promise<Result<string | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, deleteBlockSql(blockerAccountId, targetActorUri), IdRow);
    return rows[0]?.id;
  });

export const muteAccount = async (
  db: D1Database,
  accountId: string,
  targetAccountId: string | null,
  targetActorUri: string,
  input: Readonly<{ notifications: boolean; expiresAt: string | null }>,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await runTyped(
      db,
      upsertMuteSql(
        newEntityId(),
        accountId,
        targetAccountId,
        targetActorUri,
        input.notifications ? 1 : 0,
        input.expiresAt,
        nowIso(),
      ),
    );
  });

export const unmuteAccount = async (
  db: D1Database,
  accountId: string,
  targetActorUri: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, deleteMuteSql(accountId, targetActorUri), TargetActorUriRow);
    return rows.length > 0;
  });

export const listBlockedAccounts = async (
  db: D1Database,
  blockerAccountId: string,
  limit: number,
  cursor: MaxIdCursor = {},
): Promise<Result<BlockedAccount[], RepositoryError>> =>
  runD1(async () => {
    const { where, order } = idCursorFragment(cursor);
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT id, target_account_id, target_actor_uri, created_at FROM blocks
         WHERE blocker_account_id = ${blockerAccountId} ${where} ${order} LIMIT ${limit}`,
    ).all();
    const rows = parseRows(
      z.object({
        id: z.string(),
        target_account_id: z.string().nullable(),
        target_actor_uri: z.string(),
        created_at: z.string(),
      }),
      results,
    );
    // Remote targets carry no local id; they are listed by their `r_…` id.
    return rows.map((row) => ({
      id: row.id,
      accountId: row.target_account_id ?? RemoteAccountId.encode(row.target_actor_uri),
      targetActorUri: row.target_actor_uri,
      createdAt: row.created_at,
    }));
  });

export const listMutedAccounts = async (
  db: D1Database,
  accountId: string,
  limit: number,
  cursor: MaxIdCursor = {},
): Promise<Result<MutedAccount[], RepositoryError>> =>
  runD1(async () => {
    const { where, order } = idCursorFragment(cursor);
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT id, target_account_id, target_actor_uri, notifications, expires_at, created_at FROM mutes
         WHERE account_id = ${accountId}
           AND (expires_at IS NULL OR expires_at > ${nowIso()}) ${where} ${order} LIMIT ${limit}`,
    ).all();
    const rows = parseRows(
      z.object({
        id: z.string(),
        target_account_id: z.string().nullable(),
        target_actor_uri: z.string(),
        notifications: z.number(),
        expires_at: z.string().nullable(),
        created_at: z.string(),
      }),
      results,
    );
    return rows.map((row) => ({
      id: row.id,
      accountId: row.target_account_id ?? RemoteAccountId.encode(row.target_actor_uri),
      targetActorUri: row.target_actor_uri,
      notifications: row.notifications !== 0,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    }));
  });

/** Does `accountId` block `target` (a local account id or a remote actor URI)? */
export const findBlock = async (
  db: D1Database,
  accountId: string,
  target: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => (await queryTyped(db, findBlockSql(accountId, target), CountedRow)).length > 0);

/** The live mute of `target` by `accountId`, with whether it also mutes notifications. */
export const findActiveMute = async (
  db: D1Database,
  accountId: string,
  target: string,
): Promise<Result<Readonly<{ notifications: boolean }> | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(
      db,
      findActiveMuteSql(accountId, target, nowIso()),
      NotificationsRow,
    );
    const row = rows[0];
    return row ? { notifications: Number(row.notifications) !== 0 } : undefined;
  });

/**
 * Does `accountId` block, or mute notifications of, any of `targets` (local
 * account ids or remote actor URIs)? One query however many targets.
 */
export const silencesAnyOf = async (
  db: D1Database,
  accountId: string,
  targets: ReadonlyArray<string>,
): Promise<Result<boolean, RepositoryError>> =>
  targets.length === 0
    ? ok(false)
    : runD1(
        async () =>
          (
            await queryTyped(
              db,
              findSilencingOfAnyJsonSql(accountId, JSON.stringify([...new Set(targets)]), nowIso()),
              CountedRow,
            )
          ).length > 0,
      );

/**
 * SQL fragment selecting the account ids a viewer must not see: accounts the
 * viewer blocks, accounts that block the viewer, and active muted accounts.
 * An anonymous viewer (`''`) suppresses nobody.
 */
export const suppressedAccountIds = (viewerId: string, now: string): SQL => sql`(
  SELECT target_account_id FROM blocks
    WHERE blocker_account_id = ${viewerId} AND target_account_id IS NOT NULL
  UNION ALL
  SELECT blocker_account_id FROM blocks
    WHERE target_account_id = ${viewerId} AND blocker_account_id IS NOT NULL
  UNION ALL
  SELECT target_account_id FROM mutes
    WHERE account_id = ${viewerId} AND target_account_id IS NOT NULL
      AND (expires_at IS NULL OR expires_at > ${now})
)`;

/**
 * SQL fragment selecting the remote actor URIs a viewer must not see: the
 * actors it blocks, the actors that block it, and its active mutes, as
 * {@link suppressedAccountIds} for local accounts.
 */
export const suppressedActorUris = (viewerId: string, now: string): SQL => sql`(
  SELECT target_actor_uri FROM blocks WHERE blocker_account_id = ${viewerId}
  UNION
  SELECT actor_uri FROM remote_blocks WHERE account_id = ${viewerId}
  UNION
  SELECT target_actor_uri FROM mutes
    WHERE account_id = ${viewerId} AND (expires_at IS NULL OR expires_at > ${now})
)`;

/**
 * Who a viewer does not see posts from: local account ids (blocks either
 * way, active mutes) and remote actor URIs (their blocks and active mutes).
 */
export const listSuppressedAuthors = async (
  db: D1Database,
  viewerId: string,
): Promise<
  Result<
    Readonly<{ accountIds: ReadonlySet<string>; actorUris: ReadonlySet<string> }>,
    RepositoryError
  >
> => {
  const now = nowIso();
  const rows = await runD1(async () =>
    Promise.all([
      d1PrepareTyped(
        db,
        sql`SELECT id FROM accounts WHERE id IN ${suppressedAccountIds(viewerId, now)}`,
      ).all(),
      d1PrepareTyped(
        db,
        sql`SELECT target_actor_uri AS uri FROM ${suppressedActorUris(viewerId, now)}`,
      ).all(),
    ]),
  );
  if (rows.isErr()) {
    return err(rows.error);
  }
  const [accounts, actors] = rows.value;
  return ok({
    accountIds: new Set(parseRows(IdRow, accounts.results).map((row) => row.id)),
    actorUris: new Set(parseRows(UriRow, actors.results).map((row) => row.uri)),
  });
};
