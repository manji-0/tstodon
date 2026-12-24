import { and, eq, sql } from "drizzle-orm";
import { literal, qb } from "./db/builder";
import * as t from "./db/schema";
import { z } from "zod";
import { err, ok, type Result } from "neverthrow";
import type { LocalAccount } from "@tstodon/domain";
import { accountFromRow, AccountRowSchema } from "./account-store";
import {
  jsonStringArray,
  okValues,
  parseRows,
  type RepositoryError,
  runD1,
  runD1Batch,
} from "./d1";
import { d1PrepareTyped, queryTyped } from "./typed-sql";
import {
  insertRemoteStatusMentionsJson as insertRemoteStatusMentionsJsonSql,
  insertSilentRemoteStatusMentionsJson as insertSilentRemoteStatusMentionsJsonSql,
  listRemoteStatusMentions as listRemoteStatusMentionsSql,
  listShownRemoteStatusMentions as listShownRemoteStatusMentionsSql,
  silenceRemoteStatusMentionsExcept as silenceRemoteStatusMentionsExceptSql,
} from "./db/queries/remote-status-mentions";
import {
  deleteRemoteStatusRemoteMentions as deleteRemoteStatusRemoteMentionsSql,
  insertRemoteStatusRemoteMentionsJson as insertRemoteStatusRemoteMentionsJsonSql,
  listRemoteStatusRemoteMentions as listRemoteStatusRemoteMentionsSql,
} from "./db/queries/remote-status-remote-mentions";
import {
  insertSilentStatusMentionsJson as insertSilentStatusMentionsJsonSql,
  insertStatusMentionsJson as insertStatusMentionsJsonSql,
  listStatusMentionsByIds as listStatusMentionsByIdsSql,
  silenceStatusMentionsExcept as silenceStatusMentionsExceptSql,
} from "./db/queries/status-mentions";
import {
  findStatusRemoteMention as findStatusRemoteMentionSql,
  insertSilentStatusRemoteMentionsJson as insertSilentStatusRemoteMentionsJsonSql,
  insertStatusRemoteMentionsJson as insertStatusRemoteMentionsJsonSql,
  listStatusRemoteMentions as listStatusRemoteMentionsSql,
  silenceStatusRemoteMentionsExcept as silenceStatusRemoteMentionsExceptSql,
} from "./db/queries/status-remote-mentions";

const StatusIdAccountIdRow = z.object({ status_id: z.string(), account_id: z.string() });
const StatusIdActorUriRow = z.object({ status_id: z.string(), actor_uri: z.string() });

/**
 * Make the local accounts and remote actors a cached remote note names the
 * ones its document names now, in one batch of four statements however many
 * there are. `mentioned` are its mentions; one written silent before becomes
 * a real one. `addressed` only may read the note: a silent mention, which
 * never replaces a real one. A real mention that is in neither becomes
 * silent: an `Update` dropped it, and Mastodon keeps the account's access
 * (`ProcessStatusUpdateService#update_mentions!`) rather than deleting the row.
 * `remotes` (its `Mention` tags off this server) replace the remote actors it
 * mentioned, so an `Update` that adds or drops one keeps them in step.
 */
export const recordRemoteStatusMentions = async (
  db: D1Database,
  statusId: string,
  names: Readonly<{
    mentioned: ReadonlyArray<string>;
    addressed: ReadonlyArray<string>;
    remotes: ReadonlyArray<string>;
  }>,
): Promise<Result<void, RepositoryError>> => {
  const mentioned = jsonStringArray([...names.mentioned]);
  const batched = await runD1Batch(db, [
    d1PrepareTyped(db, silenceRemoteStatusMentionsExceptSql(statusId, mentioned)),
    d1PrepareTyped(db, insertRemoteStatusMentionsJsonSql(statusId, mentioned)),
    d1PrepareTyped(
      db,
      insertSilentRemoteStatusMentionsJsonSql(statusId, jsonStringArray([...names.addressed])),
    ),
    d1PrepareTyped(db, deleteRemoteStatusRemoteMentionsSql(statusId)),
    d1PrepareTyped(
      db,
      insertRemoteStatusRemoteMentionsJsonSql(statusId, jsonStringArray([...names.remotes])),
    ),
  ]);
  return batched.isErr() ? err(batched.error) : ok(undefined);
};

/**
 * Grant `accountId` access to a remote note without a mention notification,
 * as Mastodon's `Quote#ensure_quoted_access` (a silent mention). A mention
 * the note already addressed them with is left as it is.
 */
export const recordSilentRemoteStatusMention = async (
  db: D1Database,
  statusId: string,
  accountId: string,
): Promise<Result<void, RepositoryError>> => {
  const batched = await runD1Batch(db, [
    d1PrepareTyped(
      db,
      insertSilentRemoteStatusMentionsJsonSql(statusId, jsonStringArray([accountId])),
    ),
  ]);
  return batched.isErr() ? err(batched.error) : ok(undefined);
};

/**
 * Give `accountId` a silent mention of the cached remote note `statusId`
 * unless the note names it already, and make a direct note limited when it
 * does, as `Create#postprocess_audience_and_deliver`. One batch, so a
 * delivery that fails leaves both undone. Resolves to whether the mention
 * was added.
 */
export const addDeliveredRemoteStatusMention = async (
  db: D1Database,
  statusId: string,
  accountId: string,
): Promise<Result<boolean, RepositoryError>> => {
  const batched = await runD1Batch(db, [
    d1PrepareTyped(
      db,
      qb
        .update(t.remoteStatuses)
        .set({ visibility: "limited", limitedFromDirect: 1 })
        .where(
          and(
            eq(t.remoteStatuses.id, statusId),
            eq(t.remoteStatuses.visibility, literal("direct")),
            sql`NOT EXISTS (
           SELECT 1 FROM remote_status_mentions WHERE status_id = ${statusId} AND account_id = ${accountId}
         )`,
          ),
        ),
    ),
    d1PrepareTyped(
      db,
      sql`INSERT OR IGNORE INTO ${t.remoteStatusMentions} (status_id, account_id, silent) VALUES (${statusId}, ${accountId}, 1)`,
    ),
  ]);
  return batched.map(([, inserted]) => (inserted?.meta.changes ?? 0) > 0);
};

/**
 * The local accounts a cached remote note addresses with a mention, not the
 * silent ones that only grant access to it.
 */
export const listActiveRemoteStatusMentionAccountIds = async (
  db: D1Database,
  statusId: string,
): Promise<Result<ReadonlySet<string>, RepositoryError>> => {
  const rows = await runD1(async () =>
    queryTyped(
      db,
      listShownRemoteStatusMentionsSql(jsonStringArray([statusId])),
      StatusIdAccountIdRow,
    ),
  );
  return rows.map((found) => new Set(found.map((row) => row.account_id)));
};

/**
 * Who a local note names, local accounts or remote actors: `mentioned` are
 * its mentions, and `addressed` only may read it, a silent mention that never
 * replaces a real one (a quote's quoted author, `Quote#ensure_quoted_access`).
 */
export type LocalNoteMentions = Readonly<{
  mentioned: ReadonlyArray<string>;
  addressed: ReadonlyArray<string>;
}>;

/**
 * Make the local accounts a local note mentions the ones `names` gives, in
 * one batch however many there are. A mention the note no longer makes
 * becomes silent rather than going, as Mastodon's
 * `ProcessMentionsService#assign_mentions!`, so the account keeps its access.
 */
export const replaceStatusMentions = async (
  db: D1Database,
  statusId: string,
  names: LocalNoteMentions,
): Promise<Result<void, RepositoryError>> =>
  (await runD1Batch(db, [...statusMentionStatements(db, statusId, names)])).map(() => undefined);

/** {@link replaceStatusMentions} as statements, for the batch that writes the note. */
export const statusMentionStatements = (
  db: D1Database,
  statusId: string,
  names: LocalNoteMentions,
): ReadonlyArray<D1PreparedStatement> => {
  const mentioned = jsonStringArray([...names.mentioned]);
  return [
    d1PrepareTyped(db, silenceStatusMentionsExceptSql(statusId, mentioned)),
    d1PrepareTyped(db, insertStatusMentionsJsonSql(statusId, mentioned)),
    d1PrepareTyped(
      db,
      insertSilentStatusMentionsJsonSql(statusId, jsonStringArray([...names.addressed])),
    ),
  ];
};

/** {@link replaceStatusMentions} for the remote actors a local note names. */
export const replaceStatusRemoteMentions = async (
  db: D1Database,
  statusId: string,
  names: LocalNoteMentions,
): Promise<Result<void, RepositoryError>> =>
  (await runD1Batch(db, [...statusRemoteMentionStatements(db, statusId, names)])).map(
    () => undefined,
  );

/** {@link replaceStatusRemoteMentions} as statements, for the batch that writes the note. */
export const statusRemoteMentionStatements = (
  db: D1Database,
  statusId: string,
  names: LocalNoteMentions,
): ReadonlyArray<D1PreparedStatement> => {
  const mentioned = jsonStringArray([...names.mentioned]);
  return [
    d1PrepareTyped(db, silenceStatusRemoteMentionsExceptSql(statusId, mentioned)),
    d1PrepareTyped(db, insertStatusRemoteMentionsJsonSql(statusId, mentioned)),
    d1PrepareTyped(
      db,
      insertSilentStatusRemoteMentionsJsonSql(statusId, jsonStringArray([...names.addressed])),
    ),
  ];
};

/** Whether a local note mentions the remote actor, silently or not. */
export const hasStatusRemoteMention = async (
  db: D1Database,
  statusId: string,
  actorUri: string,
): Promise<Result<boolean, RepositoryError>> =>
  (
    await runD1(async () =>
      queryTyped(
        db,
        findStatusRemoteMentionSql(statusId, actorUri),
        z.object({ found: z.number() }),
      ),
    )
  ).map((rows) => rows.length > 0);

export type StatusMentions = Readonly<{
  accountIds: ReadonlyArray<string>;
  actorUris: ReadonlyArray<string>;
}>;

/** The local accounts the local notes `statusIds` show as mentions, keyed by account id. */
export const findMentionedAccounts = async (
  db: D1Database,
  statusIds: ReadonlyArray<string>,
): Promise<Result<ReadonlyMap<string, LocalAccount>, RepositoryError>> =>
  statusIds.length === 0
    ? ok(new Map<string, LocalAccount>())
    : runD1(async () => {
        const { results } = await d1PrepareTyped(
          db,
          qb
            .select({
              id: t.accounts.id,
              username: t.accounts.username,
              access_email: t.accounts.accessEmail,
              display_name: t.accounts.displayName,
              locked: t.accounts.locked,
              default_post_visibility: t.accounts.defaultPostVisibility,
              default_quote_policy: t.accounts.defaultQuotePolicy,
              public_key_pem: t.accounts.publicKeyPem,
              private_key_jwk: t.accounts.privateKeyJwk,
              created_at: t.accounts.createdAt,
              bio_text: sql`COALESCE(${t.accounts.bioText}, '')`.as("bio_text"),
            })
            .from(t.accounts).where(sql`${t.accounts.id} IN (
               SELECT account_id FROM status_mentions
               WHERE status_id IN (SELECT value FROM json_each(${jsonStringArray(statusIds)})) AND silent = 0
             )`),
        ).all();
        const accounts = okValues(parseRows(AccountRowSchema, results).map(accountFromRow));
        return new Map(accounts.map((account) => [account.id, account]));
      });

/** The mentions of each of `statusIds`, keyed by status id, read by the two queries given. */
const groupMentions = async (
  db: D1Database,
  statusIds: ReadonlyArray<string>,
  query: Readonly<{
    locals: (idsJson: string) => Parameters<typeof queryTyped>[1];
    remotes: (idsJson: string) => Parameters<typeof queryTyped>[1];
  }>,
): Promise<Result<ReadonlyMap<string, StatusMentions>, RepositoryError>> => {
  const unique = [...new Set(statusIds)];
  if (unique.length === 0) {
    return ok(new Map<string, StatusMentions>());
  }
  const idsJson = jsonStringArray(unique);
  const queried = await runD1(async () =>
    Promise.all([
      queryTyped(db, query.locals(idsJson), StatusIdAccountIdRow),
      queryTyped(db, query.remotes(idsJson), StatusIdActorUriRow),
    ]),
  );
  if (queried.isErr()) {
    return err(queried.error);
  }
  const [locals, remotes] = queried.value;
  const localsByStatus = Map.groupBy(locals, (row) => row.status_id);
  const remotesByStatus = Map.groupBy(remotes, (row) => row.status_id);
  const mentioning = new Set([...localsByStatus.keys(), ...remotesByStatus.keys()]);
  return ok(
    new Map(
      [...mentioning].map((statusId): [string, StatusMentions] => [
        statusId,
        {
          accountIds: (localsByStatus.get(statusId) ?? []).map((row) => row.account_id),
          actorUris: (remotesByStatus.get(statusId) ?? []).map((row) => row.actor_uri),
        },
      ]),
    ),
  );
};

/** Local accounts and remote actors each local note mentions, keyed by status id. */
export const listStatusMentions = (
  db: D1Database,
  statusIds: ReadonlyArray<string>,
): Promise<Result<ReadonlyMap<string, StatusMentions>, RepositoryError>> =>
  groupMentions(db, statusIds, {
    locals: listStatusMentionsByIdsSql,
    remotes: listStatusRemoteMentionsSql,
  });

/**
 * Local accounts and remote actors each cached remote note shows as its
 * mentions, keyed by status id, each list in stored order. A silent mention,
 * which only lets the account see the note, is not shown.
 */
export const listShownRemoteStatusMentions = (
  db: D1Database,
  statusIds: ReadonlyArray<string>,
): Promise<Result<ReadonlyMap<string, StatusMentions>, RepositoryError>> =>
  groupMentions(db, statusIds, {
    locals: listShownRemoteStatusMentionsSql,
    remotes: listRemoteStatusRemoteMentionsSql,
  });

/**
 * Local accounts and remote actors each cached remote note addresses, keyed
 * by status id: every mention, the silent ones included, as a limited or
 * direct note reaches them (Mastodon's `mentions`).
 */
export const listRemoteStatusMentions = (
  db: D1Database,
  statusIds: ReadonlyArray<string>,
): Promise<Result<ReadonlyMap<string, StatusMentions>, RepositoryError>> =>
  groupMentions(db, statusIds, {
    locals: listRemoteStatusMentionsSql,
    remotes: listRemoteStatusRemoteMentionsSql,
  });
