import { and, eq, type SQL, sql } from "drizzle-orm";
import { inJsonList, literal, qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import { type DomainBlockLimits, Hostname, type OutboxJob } from "@tstodon/domain";
import type { Statement } from "./db/builder";
import { ok, type Result } from "neverthrow";
import { z } from "zod";
import { findDomainBlockById } from "./admin-domain-block-store";
import { jsonStringArray, parseRows, runD1, type RepositoryError } from "./d1";
import { hostKeyRange } from "./host-key";
import { startJob } from "./inline-job";
import { measureJobPage } from "./metrics";
import { nowIso } from "./clock";
import { startSuspendedActorContentPurge } from "./suspended-actor-content";

/**
 * The limitation an instance domain block keeps on the actors it found when
 * it was made (`remote_actor_domain_limits`), as Mastodon's
 * `BlockDomainService` stores `silenced_at` / `suspended_at` on each account
 * whose account domain is at or under the domain, and on the actors first
 * cached while it is their account domain's most specific rule (the
 * `remote_actors_record_domain_limits` trigger), as
 * `ProcessAccountService#create_account` does. SQL reads
 * it through `remote_actor_domain_rules`,
 * as does account presentation ({@link listDomainBlockLimits}); the inbox and
 * signed fetches read {@link listDomainSuspendedActors}.
 */

type RecordJob = Extract<OutboxJob, { kind: "RecordDomainBlockLimits" }>;
type Cursor = RecordJob["cursor"];

/** Where a block's recording starts: the first key. */
const START: Cursor = { afterKey: "", afterRowId: 0 };

/** Rows one page records or deletes. */
const PAGE = 500;

/**
 * The next page of actors whose account domain's key is in the range
 * `[from, to)` after the cursor, {@link PAGE} of them, in the order the key's
 * index holds them (key, then row id), so a page reads its own rows and no
 * earlier ones. The actor URI's host is not read: Mastodon's
 * `Account.by_domain_and_subdomains` matches the account domain only.
 */
export const recordPageSql = (
  { from, to }: Readonly<{ from: string; to: string }>,
  cursor: Cursor,
): SQL => sql`SELECT rowid AS row_id, host_key AS key, actor_uri FROM remote_actors
    WHERE host_key >= ${from} AND host_key < ${to} AND (host_key, rowid) > (${cursor.afterKey}, ${cursor.afterRowId})
    ORDER BY host_key, rowid LIMIT ${PAGE}`;

const PageRow = z.object({ row_id: z.number(), key: z.string(), actor_uri: z.string() });

/** Forget the admin's lifts of a block. */
const forgetLifts = (db: D1Database, blockId: string): D1PreparedStatement =>
  d1PrepareTyped(
    db,
    qb.delete(t.remoteActorDomainLifts).where(eq(t.remoteActorDomainLifts.domainBlockId, blockId)),
  );

const isStart = (cursor: Cursor): boolean =>
  cursor.afterKey === START.afterKey && cursor.afterRowId === START.afterRowId;

/**
 * Record the actors of the page after `cursor` under block `blockId`, unless
 * the block no longer silences or suspends by the time the statement runs,
 * so a block changed or removed meanwhile leaves no rows. Under a
 * suspension, each actor recorded gets its content's purge, unless an admin
 * lifted the block on it or suspended it first, as Mastodon's
 * `suspend_accounts!` empties only the accounts it suspends
 * ({@link startSuspendedActorContentPurge}). The first page forgets the
 * admin's lifts of the block in the same batch, so a failure is retried with
 * the page. Resolves to the cursor after the page, `undefined` once every
 * actor is read.
 */
const recordPage = (
  db: D1Database,
  blockId: string,
  domain: Hostname,
  cursor: Cursor,
): Promise<Result<Cursor | undefined, RepositoryError>> =>
  runD1(async () => {
    const page = recordPageSql(hostKeyRange(domain), cursor);
    const results = await db.batch([
      ...(isStart(cursor) ? [forgetLifts(db, blockId)] : []),
      d1PrepareTyped(
        db,
        sql`INSERT OR IGNORE INTO remote_actor_domain_limits (domain_block_id, actor_uri)
           SELECT ${blockId}, p.actor_uri FROM (${page}) p
           WHERE EXISTS (
             SELECT 1 FROM domain_blocks WHERE id = ${blockId} AND severity IN ('silence', 'suspend')
           )`,
      ),
      d1PrepareTyped(
        db,
        sql`INSERT OR REPLACE INTO remote_actor_content_purges (actor_uri, before)
           SELECT p.actor_uri, ${nowIso()} FROM (${page}) p
           WHERE EXISTS (SELECT 1 FROM domain_blocks WHERE id = ${blockId} AND severity = 'suspend')
             AND EXISTS (
               SELECT 1 FROM remote_actor_domain_limits l
               WHERE l.domain_block_id = ${blockId} AND l.actor_uri = p.actor_uri
             )
             AND NOT EXISTS (
               SELECT 1 FROM remote_actor_domain_lifts x
               WHERE x.domain_block_id = ${blockId} AND x.actor_uri = p.actor_uri AND x.severity = 'suspend'
             )
             AND NOT EXISTS (
               SELECT 1 FROM remote_actor_moderation m
               WHERE m.actor_uri = p.actor_uri AND m.moderation = 'Suspended'
             )`,
      ),
      d1PrepareTyped(db, page),
    ]);
    const rows = parseRows(PageRow, results.at(-1)?.results);
    const last = rows.at(-1);
    if (last !== undefined && rows.length === PAGE) {
      return { afterKey: last.key, afterRowId: last.row_id };
    }
    return undefined;
  });

/** Delete the next page of rows a lifted block left, with its lifts. */
const forgetPage = (db: D1Database, blockId: string): Promise<Result<number, RepositoryError>> =>
  runD1(async () => {
    const [deleted] = await db.batch([
      d1PrepareTyped(
        db,
        qb.delete(t.remoteActorDomainLimits).where(sql`rowid IN (
             SELECT rowid FROM remote_actor_domain_limits WHERE domain_block_id = ${blockId} LIMIT ${PAGE}
           )`),
      ),
      forgetLifts(db, blockId),
    ]);
    return deleted?.meta.changes ?? 0;
  });

/**
 * Run one page of {@link startDomainBlockLimits}: record while the block
 * silences or suspends, delete once it is a `noop` or gone. A page queues the
 * next one; the last queues the purge of what a suspension's actors had. A
 * retry runs the same page again, and its rows are recorded once, so a retry
 * or a second job for the same block converges.
 */
export const processRecordDomainBlockLimitsJob = (env: Env, job: RecordJob) =>
  measureJobPage(env, job.kind, async () => {
    const found = await findDomainBlockById(env.DB, job.domainBlockId);
    if (found.isErr()) {
      return { outcome: "retry", size: 0, chained: false };
    }
    const block = found.value;
    if (block === undefined || block.severity === "noop") {
      const forgotten = await forgetPage(env.DB, job.domainBlockId);
      if (forgotten.isErr()) {
        return { outcome: "retry", size: 0, chained: false };
      }
      const chained = forgotten.value === PAGE;
      if (chained) {
        await env.OUTBOX_PROCESS_QUEUE.send(job);
      }
      return { outcome: "ok", size: forgotten.value, chained, step: "Forget" };
    }
    const next = await recordPage(env.DB, block.id, Hostname.ofAuthority(block.domain), job.cursor);
    if (next.isErr()) {
      return { outcome: "retry", size: 0, chained: false };
    }
    if (next.value !== undefined) {
      await env.OUTBOX_PROCESS_QUEUE.send({ ...job, cursor: next.value });
    } else {
      await startSuspendedActorContentPurge(env);
    }
    return { outcome: "ok", size: -1, chained: next.value !== undefined, step: "Record" };
  });

const applyJob = (domainBlockId: string): RecordJob => ({
  kind: "RecordDomainBlockLimits",
  domainBlockId,
  cursor: START,
});

/**
 * Bring the actors a block limits in line with the block as it now stands,
 * in queued pages: a block may cover more actors than one request can write.
 * Lifting needs no page to take effect, since readers join the block's
 * current severity; the pages only delete the rows it left. Applying the
 * block again limits every actor it covers again, as each run of Mastodon's
 * `DomainBlockWorker` does (`process_domain_block!` over the accounts
 * `without_silenced` / `without_suspended`): its first page forgets the
 * admin's lifts of the block.
 */
export const startDomainBlockLimits = (env: Env, domainBlockId: string): Promise<void> =>
  startJob(env, applyJob(domainBlockId), processRecordDomainBlockLimitsJob, "Queued");

/** Distinct blocks with rows one hourly sweep looks at. */
const RESUME_SCAN = 200;

/** Messages one `sendBatch` takes. */
const QUEUE_BATCH = 100;

const BlockIdRow = z.object({ id: z.string() });

/**
 * The blocks with rows left in `remote_actor_domain_limits` that no longer
 * silence or suspend: removed, or made a `noop`. The distinct block ids are
 * walked one index seek each, never the rows themselves.
 */
const listLiftedDomainBlockIds = (db: D1Database): Promise<Result<string[], RepositoryError>> =>
  runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      sql`WITH RECURSIVE ids(id, n) AS (
           SELECT (SELECT min(domain_block_id) FROM ${t.remoteActorDomainLimits}), 1
           UNION ALL
           SELECT (SELECT min(domain_block_id) FROM ${t.remoteActorDomainLimits} WHERE domain_block_id > ids.id), n + 1
           FROM ids WHERE ids.id IS NOT NULL AND n < ${RESUME_SCAN}
         )
         SELECT id FROM ids
         WHERE id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM ${t.domainBlocks} d WHERE d.id = ids.id AND d.severity IN ('silence', 'suspend')
         )`,
    ).all();
    return parseRows(BlockIdRow, results).map((row) => row.id);
  });

/**
 * Queue the deletion of the rows each lifted block left, for a chain that
 * stopped before it finished: a next page that could not be queued, or a job
 * that gave up its retries (hourly cron). A chain still running gets a
 * second job; both delete what is left.
 */
export const processResumeLiftedDomainBlockLimitsJob = (env: Env) =>
  measureJobPage(env, "ResumeLiftedDomainBlockLimits", async () => {
    const lifted = await listLiftedDomainBlockIds(env.DB);
    if (lifted.isErr()) {
      return { outcome: "retry", size: -1, chained: false };
    }
    const jobs = lifted.value.map(applyJob);
    for (let start = 0; start < jobs.length; start += QUEUE_BATCH) {
      await env.OUTBOX_PROCESS_QUEUE.sendBatch(
        jobs.slice(start, start + QUEUE_BATCH).map((body) => ({ body })),
      );
    }
    return { outcome: "ok", size: jobs.length, chained: jobs.length > 0 };
  });

const ActorUriRow = z.object({ actor_uri: z.string() });

/** The actors among `actorUris` that a suspension suspended when it was made, unless an admin lifted it. */
export const listDomainSuspendedActors = async (
  db: D1Database,
  actorUris: ReadonlyArray<string>,
): Promise<Result<ReadonlySet<string>, RepositoryError>> => {
  if (actorUris.length === 0) {
    return ok(new Set());
  }
  return runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      qb
        .selectDistinct({ actor_uri: t.remoteActorDomainLimits.actorUri })
        .from(t.remoteActorDomainLimits)
        .innerJoin(t.domainBlocks, eq(t.domainBlocks.id, t.remoteActorDomainLimits.domainBlockId))
        .where(
          and(
            eq(t.domainBlocks.severity, literal("suspend")),
            inJsonList(
              t.remoteActorDomainLimits.actorUri,
              jsonStringArray([...new Set(actorUris)]),
            ),
            sql`NOT EXISTS (
             SELECT 1 FROM remote_actor_domain_lifts x
             WHERE x.domain_block_id = ${t.remoteActorDomainLimits.domainBlockId} AND x.actor_uri = ${t.remoteActorDomainLimits.actorUri}
               AND x.severity = 'suspend'
           )`,
          ),
        ),
    ).all();
    return new Set(parseRows(ActorUriRow, results).map((row) => row.actor_uri));
  });
};

/** The severity of a domain block one actor's lift undoes. */
export type LiftedSeverity = "silence" | "suspend";

/**
 * The CTEs ending in `held(actor_uri, block_id, severity)`: the silences and
 * suspensions instance domain blocks hold on each actor the JSON array
 * `actorUrisJson` lists, as `remote_actor_domain_rules` yields them. The view joins every
 * block to an actor's key range, so it scans `domain_blocks` once per actor;
 * here each of the actor's host keys is spelled as its parent domains' keys,
 * each seeks `idx_domain_blocks_domain_key`, and the longest key that matches
 * is the host's rule. The rows a block recorded and the admin's lifts are
 * read by actor. `CROSS JOIN` keeps the actors' rows outermost: without
 * `ANALYZE` statistics SQLite may otherwise scan `domain_blocks` first.
 */
const heldCtes = (actorUrisJson: string): SQL => sql`WITH RECURSIVE
  listed(actor_uri) AS (SELECT DISTINCT value FROM json_each(${actorUrisJson})),
  keys(actor_uri, key) AS (
    SELECT r.actor_uri, r.host_key FROM remote_actors r
    WHERE r.actor_uri IN (SELECT actor_uri FROM listed) AND r.host_key IS NOT NULL
    UNION
    SELECT r.actor_uri, r.uri_host_key FROM remote_actors r
    WHERE r.actor_uri IN (SELECT actor_uri FROM listed) AND r.uri_host_key IS NOT NULL
  ),
  prefixes(actor_uri, key, prefix, rest) AS (
    SELECT actor_uri, key, '', key FROM keys
    UNION ALL
    SELECT actor_uri, key, prefix || substr(rest, 1, instr(rest, '.')),
      substr(rest, instr(rest, '.') + 1)
    FROM prefixes WHERE instr(rest, '.') > 0
  ),
  matched(actor_uri, key, block_id, severity, key_length) AS (
    SELECT p.actor_uri, p.key, d.id, d.severity, length(d.domain_key)
    FROM prefixes p CROSS JOIN domain_blocks d ON d.domain_key = p.prefix
    WHERE p.prefix <> ''
  ),
  ruled(actor_uri, block_id, severity) AS (
    SELECT m.actor_uri, m.block_id, m.severity FROM matched m
    WHERE NOT EXISTS (
      SELECT 1 FROM matched n
      WHERE n.actor_uri = m.actor_uri AND n.key = m.key AND n.key_length > m.key_length
    )
    UNION ALL
    SELECT l.actor_uri, d.id, d.severity FROM remote_actor_domain_limits l
    CROSS JOIN domain_blocks d ON d.id = l.domain_block_id
    WHERE l.actor_uri IN (SELECT actor_uri FROM listed)
  ),
  held(actor_uri, block_id, severity) AS (
    SELECT h.actor_uri, h.block_id, h.severity FROM ruled h
    WHERE h.severity IN ('silence', 'suspend') AND NOT EXISTS (
      SELECT 1 FROM remote_actor_domain_lifts x
      WHERE x.actor_uri = h.actor_uri AND x.domain_block_id = h.block_id
        AND x.severity = h.severity
    )
  )`;

/** The blocks that hold `severity` on the actor now. */
export const listLimitingDomainBlockIds = (
  db: D1Database,
  actorUri: string,
  severity: LiftedSeverity,
): Promise<Result<string[], RepositoryError>> =>
  runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      sql`${heldCtes(jsonStringArray([actorUri]))} SELECT DISTINCT block_id AS id FROM held WHERE severity = ${severity}`,
    ).all();
    return parseRows(BlockIdRow, results).map((row) => row.id);
  });

/**
 * The statements that lift `severity` of blocks `blockIds` on the actor, as
 * Mastodon's per-account `unsilence!` / `unsuspend!` clear the
 * `silenced_at` / `suspended_at` that `BlockDomainService` set, until the
 * block is applied again ({@link startDomainBlockLimits}).
 */
export const liftDomainBlockLimitsSql = (
  actorUri: string,
  severity: LiftedSeverity,
  blockIds: ReadonlyArray<string>,
): Statement[] =>
  blockIds.map(
    (
      id,
    ) => sql`INSERT OR REPLACE INTO remote_actor_domain_lifts (domain_block_id, actor_uri, severity)
          VALUES (${id}, ${actorUri}, ${severity})`,
  );

const LimitsRow = z.object({ actor_uri: z.string(), silenced: z.number(), suspended: z.number() });

/**
 * The silence and the suspension the instance domain blocks hold on each of
 * `actorUris`, as Mastodon's `silenced_at` / `suspended_at` that
 * `BlockDomainService` or `ProcessAccountService#create_account` set. Actors
 * no block limits are absent.
 */
export const listDomainBlockLimits = async (
  db: D1Database,
  actorUris: ReadonlyArray<string>,
): Promise<Result<ReadonlyMap<string, DomainBlockLimits>, RepositoryError>> => {
  if (actorUris.length === 0) {
    return ok(new Map());
  }
  return runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      sql`${heldCtes(jsonStringArray([...new Set(actorUris)]))}
         SELECT actor_uri, max(severity = 'silence') AS silenced, max(severity = 'suspend') AS suspended
         FROM held GROUP BY actor_uri`,
    ).all();
    return new Map(
      parseRows(LimitsRow, results).map(
        (row) =>
          [
            row.actor_uri,
            { silenced: row.silenced !== 0, suspended: row.suspended !== 0 },
          ] as const,
      ),
    );
  });
};
