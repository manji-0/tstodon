import {
  Quote,
  type QuotedTargetValue,
  type QuoteState,
  type QuoteValue,
  StatusTarget,
  type StatusTargetValue,
} from "@tstodon/domain";
import type { Result } from "neverthrow";
import { z } from "zod";
import { nowIso } from "./clock";
import { jsonStringArray, parseRows, runD1, sqlInJsonEach, type RepositoryError } from "./d1";
import { SUPPRESSED_ACCOUNT_IDS_SQL, SUPPRESSED_ACTOR_URIS_SQL } from "./block-mute-store";
import { statusTargetColumns } from "./status-store";

/** Who may quote a status, as Mastodon's `quote_approval_policy` names it. */
export const QuotePolicySchema = ["public", "followers", "nobody"] as const;
export type QuotePolicy = (typeof QuotePolicySchema)[number];

/** Direct posts are never quotable; followers-only posts default to followers. */
export const defaultQuotePolicy = (visibility: string): QuotePolicy => {
  if (visibility === "direct") {
    return "nobody";
  }
  if (visibility === "private") {
    return "followers";
  }
  return "public";
};

export const isQuotePolicy = (raw: string): raw is QuotePolicy =>
  QuotePolicySchema.some((policy) => policy === raw);

const QuoteDbRow = z.object({
  id: z.string(),
  status_id: z.string().nullable(),
  remote_status_id: z.string().nullable(),
  quoted_status_id: z.string().nullable(),
  quoted_remote_status_id: z.string().nullable(),
  quoted_uri: z.string().nullable(),
  state: z.string(),
  approval_uri: z.string().nullable(),
  activity_uri: z.string().nullable(),
  legacy: z.number(),
  created_at: z.string(),
});
const TargetRow = z.object({
  status_id: z.string().nullable(),
  remote_status_id: z.string().nullable(),
});
const QuoteEdgeRow = z.object({ status_id: z.string(), account_id: z.string() });
const PolicyRow = z.object({ policy: z.string() });
const StatusPolicyRow = z.object({ status_id: z.string(), policy: z.string() });

const targetOf = (local: string | null, remote: string | null) =>
  local !== null
    ? { kind: "LocalStatus", statusId: local }
    : { kind: "RemoteStatus", statusId: remote };

const quotedOf = (row: z.infer<typeof QuoteDbRow>) =>
  row.quoted_uri !== null
    ? { kind: "Unresolved", uri: row.quoted_uri }
    : targetOf(row.quoted_status_id, row.quoted_remote_status_id);

/** The quoted end as its three columns: a local status, a remote one, or an unresolved URI. */
const quotedColumns = (
  quoted: QuotedTargetValue,
): readonly [local: string | null, remote: string | null, uri: string | null] =>
  quoted.kind === "Unresolved" ? [null, null, quoted.uri] : [...statusTargetColumns(quoted), null];

const stateOf = (state: string, approvalUri: string | null) => {
  switch (state) {
    case "accepted":
      return {
        kind: "Accepted",
        approval: approvalUri === null ? { kind: "Implicit" } : { kind: "Stamp", uri: approvalUri },
      };
    case "pending":
      return { kind: "Pending" };
    case "rejected":
      return { kind: "Rejected" };
    case "revoked":
      return { kind: "Revoked" };
    case "deleted":
      return { kind: "Deleted" };
    default:
      return undefined;
  }
};

/** A stored row as a quote; a row that does not parse is left out. */
const toQuote = (row: z.infer<typeof QuoteDbRow>): QuoteValue[] => {
  const quote = Quote.parse({
    id: row.id,
    quoting: targetOf(row.status_id, row.remote_status_id),
    quoted: quotedOf(row),
    state: stateOf(row.state, row.approval_uri),
    legacy: row.legacy === 1,
    activityUri: row.activity_uri ?? undefined,
    createdAt: row.created_at,
  });
  return quote.isOk() ? [quote.value] : [];
};

const stateColumns = (state: QuoteState): readonly [state: string, approvalUri: string | null] => {
  switch (state.kind) {
    case "Accepted":
      return ["accepted", state.approval.kind === "Stamp" ? state.approval.uri : null];
    case "Pending":
      return ["pending", null];
    case "Rejected":
      return ["rejected", null];
    case "Revoked":
      return ["revoked", null];
    case "Deleted":
      return ["deleted", null];
  }
};

/** The local and the remote ids among `targets`, as two {@link sqlInJsonEach} binds. */
const targetIdBinds = (targets: ReadonlyArray<StatusTargetValue>): readonly [string, string] => [
  jsonStringArray(targets.filter((t) => t.kind === "LocalStatus").map((t) => t.statusId)),
  jsonStringArray(targets.filter((t) => t.kind === "RemoteStatus").map((t) => t.statusId)),
];

const SELECT =
  "id, status_id, remote_status_id, quoted_status_id, quoted_remote_status_id, quoted_uri, state, approval_uri, activity_uri, legacy, created_at";

/**
 * Record a quote. A remote note's `Create` and its author's `QuoteRequest`
 * may both find no quote and both record it. The second writer then keeps
 * the stored row and its id: a pending row of the same quoted end takes the
 * second writer's state when that one is decided, and a decided row
 * (accepted on a `QuoteRequest`, say) is never set back to pending.
 */
export const insertStatusQuote = async (
  db: D1Database,
  quote: QuoteValue,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    const [state, approvalUri] = stateColumns(quote.state);
    await db
      .prepare(
        `INSERT INTO status_quotes (id, status_id, remote_status_id, quoted_status_id,
           quoted_remote_status_id, quoted_uri, state, approval_uri, activity_uri, legacy,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(remote_status_id) DO UPDATE SET state = excluded.state,
           approval_uri = excluded.approval_uri, legacy = excluded.legacy,
           updated_at = excluded.updated_at
         WHERE status_quotes.state = 'pending' AND excluded.state <> 'pending'
           AND status_quotes.quoted_status_id IS excluded.quoted_status_id
           AND status_quotes.quoted_remote_status_id IS excluded.quoted_remote_status_id
           AND status_quotes.quoted_uri IS excluded.quoted_uri`,
      )
      .bind(
        quote.id,
        ...statusTargetColumns(quote.quoting),
        ...quotedColumns(quote.quoted),
        state,
        approvalUri,
        quote.activityUri ?? null,
        quote.legacy ? 1 : 0,
        quote.createdAt,
        quote.createdAt,
      )
      .run();
  });

/**
 * Write a quote's state, approval, and activity after a transition, with its
 * quoted end and `legacy` flag, which change when an unresolved quoted note
 * is resolved or a note is edited.
 */
export const saveQuoteState = async (
  db: D1Database,
  quote: QuoteValue,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    const [state, approvalUri] = stateColumns(quote.state);
    await db
      .prepare(
        `UPDATE status_quotes SET quoted_status_id = ?, quoted_remote_status_id = ?, quoted_uri = ?,
           state = ?, approval_uri = ?, activity_uri = ?, legacy = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        ...quotedColumns(quote.quoted),
        state,
        approvalUri,
        quote.activityUri ?? null,
        quote.legacy ? 1 : 0,
        nowIso(),
        quote.id,
      )
      .run();
  });

/** Forget the quote a status makes, as when its author drops the quote in an edit. */
export const deleteQuoteByQuoting = async (
  db: D1Database,
  target: StatusTargetValue,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await db
      .prepare(
        `DELETE FROM status_quotes WHERE ${target.kind === "LocalStatus" ? "status_id" : "remote_status_id"} = ?`,
      )
      .bind(target.statusId)
      .run();
  });

/**
 * The quotes of a page's local and remote statuses. With table statistics,
 * it seeks the partial indexes on the quoting columns, not the mostly-NULL
 * unique ones (migration 0016, `quote-plans.test.ts`).
 */
export const QUOTES_BY_QUOTING_SQL = `SELECT ${SELECT} FROM status_quotes
  WHERE status_id ${sqlInJsonEach()} OR remote_status_id ${sqlInJsonEach()}`;

/** The quotes made by several quoting statuses, keyed by quoting status id. */
export const findQuotesByQuoting = async (
  db: D1Database,
  targets: ReadonlyArray<StatusTargetValue>,
): Promise<Result<ReadonlyMap<string, QuoteValue>, RepositoryError>> =>
  runD1(async () => {
    if (targets.length === 0) {
      return new Map<string, QuoteValue>();
    }
    const { results } = await db
      .prepare(QUOTES_BY_QUOTING_SQL)
      .bind(...targetIdBinds(targets))
      .all();
    return new Map(
      parseRows(QuoteDbRow, results)
        .flatMap(toQuote)
        .map((quote) => [quote.quoting.statusId, quote]),
    );
  });

/** The quote a status makes, if it quotes one. */
export const findQuoteByQuoting = async (
  db: D1Database,
  target: StatusTargetValue,
): Promise<Result<QuoteValue | undefined, RepositoryError>> =>
  (await findQuotesByQuoting(db, [target])).map((quotes) => quotes.get(target.statusId));

/** A quote by its id, as its stamp URI names it. */
export const findQuoteById = async (
  db: D1Database,
  id: string,
): Promise<Result<QuoteValue | undefined, RepositoryError>> =>
  runD1(async () => {
    const { results } = await db
      .prepare(`SELECT ${SELECT} FROM status_quotes WHERE id = ? LIMIT 1`)
      .bind(id)
      .all();
    return parseRows(QuoteDbRow, results).flatMap(toQuote)[0];
  });

const findQuotesWhere = async (
  db: D1Database,
  column: "activity_uri" | "approval_uri",
  value: string,
): Promise<Result<QuoteValue[], RepositoryError>> =>
  runD1(async () => {
    const { results } = await db
      .prepare(`SELECT ${SELECT} FROM status_quotes WHERE ${column} = ? ORDER BY id`)
      .bind(value)
      .all();
    return parseRows(QuoteDbRow, results).flatMap(toQuote);
  });

/** The quote a `QuoteRequest` asked for, by the request's id. */
export const findQuoteByActivityUri = async (
  db: D1Database,
  uri: string,
): Promise<Result<QuoteValue | undefined, RepositoryError>> =>
  (await findQuotesWhere(db, "activity_uri", uri)).map((quotes) => quotes[0]);

/**
 * The quotes a remote quoted author's stamp approved, by the stamp's URI.
 * Several quotes may name one URI (as on Mastodon, it is not unique), so the
 * caller picks the one the stamp's author may answer for.
 */
export const findQuotesByApprovalUri = (
  db: D1Database,
  uri: string,
): Promise<Result<QuoteValue[], RepositoryError>> => findQuotesWhere(db, "approval_uri", uri);

/** One accepted quote of a status: the quote row's id, which pages the list, and the quoting status. */
export type QuotePageEntry = Readonly<{ quoteId: string; quoting: StatusTargetValue }>;

/** Mastodon's `paginate_by_max_id` over quote ids: both bounds apply, `min_id` is not read. */
export type QuoteCursor = Readonly<{ maxId?: string | undefined; sinceId?: string | undefined }>;

const QuotePageRow = TargetRow.extend({ quote_id: z.string() });

/**
 * Mastodon's `QuotesController#set_statuses` up to its `LIMIT`: the accepted
 * quotes of one status whose quoting status exists, without those by an
 * author `viewerId` blocks, mutes, or is blocked by (`not_excluded_by_account`;
 * none for `undefined`), newest quoting status first, the cursor on quote ids.
 */
export const listQuotePage = async (
  db: D1Database,
  quoted: StatusTargetValue,
  viewerId: string | undefined,
  limit: number,
  cursor: QuoteCursor = {},
): Promise<Result<ReadonlyArray<QuotePageEntry>, RepositoryError>> =>
  runD1(async () => {
    const viewer = viewerId ?? "";
    const now = nowIso();
    const bounds = [
      ...(cursor.maxId ? [{ sql: "AND q.id < ?", bind: cursor.maxId }] : []),
      ...(cursor.sinceId ? [{ sql: "AND q.id > ?", bind: cursor.sinceId }] : []),
    ];
    const { results } = await db
      .prepare(
        `SELECT q.id AS quote_id, q.status_id, q.remote_status_id
         FROM status_quotes AS q
         LEFT JOIN statuses AS s ON s.id = q.status_id
         LEFT JOIN remote_statuses AS r ON r.id = q.remote_status_id
         WHERE q.${quoted.kind === "LocalStatus" ? "quoted_status_id" : "quoted_remote_status_id"} = ?
           AND q.state = 'accepted'
           AND (s.id IS NOT NULL OR r.id IS NOT NULL)
           AND COALESCE(s.account_id, '') NOT IN ${SUPPRESSED_ACCOUNT_IDS_SQL}
           AND COALESCE(r.actor_uri, '') NOT IN ${SUPPRESSED_ACTOR_URIS_SQL}
           ${bounds.map((bound) => bound.sql).join(" ")}
         ORDER BY COALESCE(q.status_id, q.remote_status_id) DESC, q.id DESC
         LIMIT ?`,
      )
      .bind(
        quoted.statusId,
        viewer,
        viewer,
        viewer,
        now,
        viewer,
        viewer,
        viewer,
        now,
        ...bounds.map((bound) => bound.bind),
        limit,
      )
      .all();
    return parseRows(QuotePageRow, results).flatMap((row) => {
      const target = StatusTarget.parse(targetOf(row.status_id, row.remote_status_id));
      return target.isOk() ? [{ quoteId: row.quote_id, quoting: target.value }] : [];
    });
  });

/** The local authors and statuses of the accepted quotes of one local or remote status. */
export const listAcceptedQuoteEdges = async (
  db: D1Database,
  quoted: StatusTargetValue,
): Promise<Result<ReadonlyArray<{ statusId: string; accountId: string }>, RepositoryError>> =>
  runD1(async () => {
    const { results } = await db
      .prepare(
        `SELECT q.status_id AS status_id, s.account_id AS account_id
         FROM status_quotes q JOIN statuses s ON s.id = q.status_id
         WHERE q.${quoted.kind === "LocalStatus" ? "quoted_status_id" : "quoted_remote_status_id"} = ?
           AND q.state = 'accepted'`,
      )
      .bind(quoted.statusId)
      .all();
    return parseRows(QuoteEdgeRow, results).map((row) => ({
      statusId: row.status_id,
      accountId: row.account_id,
    }));
  });

/** The stored quote policy of a status, when its author set one. */
export const findStatusQuotePolicy = async (
  db: D1Database,
  statusId: string,
): Promise<Result<QuotePolicy | undefined, RepositoryError>> =>
  runD1(async () => {
    const { results } = await db
      .prepare("SELECT policy FROM status_quote_policies WHERE status_id = ? LIMIT 1")
      .bind(statusId)
      .all();
    const policy = parseRows(PolicyRow, results)[0]?.policy;
    return policy !== undefined && isQuotePolicy(policy) ? policy : undefined;
  });

/** The stored quote policies of several statuses, keyed by status id. */
export const findStatusQuotePolicies = async (
  db: D1Database,
  statusIds: ReadonlyArray<string>,
): Promise<Result<ReadonlyMap<string, QuotePolicy>, RepositoryError>> =>
  runD1(async () => {
    if (statusIds.length === 0) {
      return new Map<string, QuotePolicy>();
    }
    const { results } = await db
      .prepare(
        `SELECT status_id, policy FROM status_quote_policies
         WHERE status_id IN (${statusIds.map(() => "?").join(", ")})`,
      )
      .bind(...statusIds)
      .all();
    return new Map(
      parseRows(StatusPolicyRow, results).flatMap(
        ({ status_id, policy }): [string, QuotePolicy][] =>
          isQuotePolicy(policy) ? [[status_id, policy]] : [],
      ),
    );
  });

/** Store (or replace) a status's quote policy. */
export const setStatusQuotePolicy = async (
  db: D1Database,
  statusId: string,
  policy: QuotePolicy,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await quotePolicyStatement(db, statusId, policy).run();
  });

/** {@link setStatusQuotePolicy} as a statement, for the batch that writes the note. */
export const quotePolicyStatement = (
  db: D1Database,
  statusId: string,
  policy: QuotePolicy,
): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO status_quote_policies (status_id, policy) VALUES (?, ?)
       ON CONFLICT(status_id) DO UPDATE SET policy = excluded.policy`,
    )
    .bind(statusId, policy);

const StaleRefreshRow = z.object({ id: z.string(), updated_at: z.string() });
const ClaimedRow = z.object({ id: z.string() });

/**
 * The accepted quote a status makes on a remote stamp, when it was last
 * checked or changed before `staleBefore`, with that instant: a quote due
 * for a refresh, as Mastodon's `Quote#schedule_refresh_if_stale!`.
 */
export const findStaleQuoteRefresh = async (
  db: D1Database,
  statusId: string,
  staleBefore: string,
): Promise<Result<Readonly<{ id: string; updatedAt: string }> | undefined, RepositoryError>> =>
  runD1(async () => {
    const { results } = await db
      .prepare(
        `SELECT id, updated_at FROM status_quotes
         WHERE (status_id = ? OR remote_status_id = ?)
           AND state = 'accepted' AND approval_uri IS NOT NULL AND updated_at <= ?
         LIMIT 1`,
      )
      .bind(statusId, statusId, staleBefore)
      .all();
    const row = parseRows(StaleRefreshRow, results)[0];
    return row && { id: row.id, updatedAt: row.updated_at };
  });

/**
 * Mark a quote as checked at `claimedAt`, unless someone did since
 * `previous` (Mastodon's `quote.touch` under the worker's lock); `false`
 * when another view claimed it first.
 */
export const claimQuoteRefresh = async (
  db: D1Database,
  id: string,
  previous: string,
  claimedAt: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const { results } = await db
      .prepare(
        "UPDATE status_quotes SET updated_at = ? WHERE id = ? AND updated_at = ? RETURNING id",
      )
      .bind(claimedAt, id, previous)
      .all();
    return parseRows(ClaimedRow, results).length > 0;
  });
