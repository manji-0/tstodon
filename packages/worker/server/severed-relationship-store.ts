import { and, desc, eq, lt, or, sql, type SQL } from "drizzle-orm";
import { inJsonList, jsonValues, literal, qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import type { ApiAccountRelationshipSeveranceEventJSON } from "@tstodon/api";
import { schemaResult } from "@tstodon/core";
import { err, type Result } from "neverthrow";
import type { Hostname } from "@tstodon/domain";
import { z } from "zod";
import { nowIso } from "./clock";
import { jsonStringArray, parseRows, type RepositoryError, runD1, runD1Batch } from "./d1";
import { hostKeyRange } from "./host-key";
import { newEntityId } from "./ids";
import { parseJsonColumn } from "./json-column";

/**
 * Severed relationships: the follows a moderation decision removed, kept so
 * that the accounts that lost them can see and download the lists (Mastodon's
 * `RelationshipSeveranceEvent`, `AccountRelationshipSeveranceEvent`, and
 * `SeveredRelationship`).
 */

/** Mastodon's event types: a suspended server, a server a user blocked, a suspended remote account. */
export const SeveranceTypeSchema = z.union([
  z.literal("domain_block"),
  z.literal("user_domain_block"),
  z.literal("account_suspension"),
]);

export type SeveranceType = z.infer<typeof SeveranceTypeSchema>;

/**
 * Whose follows a decision removes at once: every actor of a server. One
 * suspended actor's are removed in pages ({@link severActorPage}).
 */
export type SeveranceScope = Readonly<{ kind: "Domain"; domain: Hostname }>;

/** A decision to sever, as the caller names it. */
export type SeveranceInput = Readonly<{
  scope: SeveranceScope;
  type: SeveranceType;
  /** The domain or account address the event is listed under. */
  targetName: string;
}>;

/** What one local account lost in one event: the row its notification and downloads point at. */
export type AccountSeveranceEvent = Readonly<{
  /** The id the Mastodon API shows as the event's, and the download URLs use. */
  id: string;
  accountId: string;
  type: SeveranceType;
  targetName: string;
  purged: boolean;
  followersCount: number;
  followingCount: number;
  createdAt: string;
}>;

/** Which side of a lost follow the account was on. */
export type SeveranceDirection = "followers" | "following";

/** One line of a download. `followers` have only an address. */
export type SeveredFollow = Readonly<{
  acct: string;
  reblogs: boolean;
  notify: boolean;
  languages: ReadonlyArray<string>;
}>;

/**
 * The actors in a scope, `r` being `remote_actors`. An admin block names a
 * hostname, so it matches the account domain's (`host`) or the actor URI's
 * (`uri_host`), as `RemoteActor.onAnyHost`, covers every port of it, and
 * covers its subdomains, as `Account.by_domain_and_subdomains`. An empty
 * domain matches no actor.
 */
const actorMatch = (scope: SeveranceScope): SQL => {
  switch (scope.kind) {
    case "Domain": {
      if (scope.domain === "") {
        return sql`0`;
      }
      const { from, to } = hostKeyRange(scope.domain);
      return sql`((r.host_key >= ${from} AND r.host_key < ${to}) OR (r.uri_host_key >= ${from} AND r.uri_host_key < ${to}))`;
    }
  }
};

const AccountIdRowSchema = z.object({ local_account_id: z.string() });

/**
 * Record and remove the follows between local accounts and the actors in
 * `scope`: accepted follows by a local account (`outbound_follows`) and of it
 * (`remote_follows`) are written to the event first; the actors' requests
 * still pending are removed unrecorded, as Mastodon's `DeleteAccountService`
 * deletes the account's `follow_requests`. Local accounts' pending requests to
 * the actors stay, as Mastodon keeps them. One account event
 * is made for each local account that lost a follow. Nothing is written for a
 * decision that affects nobody.
 *
 * The same batch writes a `severance_notices` row for each accepted follow
 * removed, the `Reject(Follow)` or `Undo(Follow)` the actor's server is owed,
 * which the `SendSeveranceNotices` pages send: a notice outlives a failure
 * after the batch.
 *
 * It resolves to the account events made, for the caller to notify. The
 * accounts are listed before the batch, so an account that gains its first
 * follow of the scope in between loses it without an event of its own.
 */
export const severRelationships = async (
  db: D1Database,
  input: SeveranceInput,
): Promise<Result<ReadonlyArray<AccountSeveranceEvent>, RepositoryError>> => {
  const match = actorMatch(input.scope);
  const matchingActors = sql`SELECT r.actor_uri FROM remote_actors r WHERE ${match}`;
  const affected = await runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT DISTINCT local_account_id FROM (
           SELECT o.account_id AS local_account_id
           FROM outbound_follows o JOIN remote_actors r ON r.actor_uri = o.actor_uri
           WHERE o.state = 'Accepted' AND ${match}
           UNION
           SELECT f.target_account_id
           FROM remote_follows f JOIN remote_actors r ON r.actor_uri = f.remote_actor_uri
           WHERE f.follow_kind = 'Accepted' AND ${match}
         )`,
    ).all();
    return (results ?? []).flatMap((row) => {
      const parsed = schemaResult(AccountIdRowSchema)(row);
      return parsed.isOk() ? [parsed.value.local_account_id] : [];
    });
  });
  if (affected.isErr()) {
    return err(affected.error);
  }
  const now = nowIso();
  const eventId = newEntityId();
  const accountEvents = affected.value.map((accountId) => ({ id: newEntityId(), accountId }));
  const removals = [
    d1PrepareTyped(
      db,
      sql`INSERT OR IGNORE INTO severance_notices
           (id, kind, account_id, actor_uri, follow_activity_id, created_at)
         SELECT 'Undo:' || o.id, 'Undo', o.account_id, o.actor_uri, o.follow_activity_id, ${now}
         FROM outbound_follows o JOIN remote_actors r ON r.actor_uri = o.actor_uri
         WHERE o.state = 'Accepted' AND o.follow_activity_id IS NOT NULL AND ${match}`,
    ),
    d1PrepareTyped(
      db,
      sql`INSERT OR IGNORE INTO severance_notices
           (id, kind, account_id, actor_uri, follow_activity_id, created_at)
         SELECT 'Reject:' || f.id, 'Reject', f.target_account_id, f.remote_actor_uri,
                f.follow_activity_id, ${now}
         FROM remote_follows f JOIN remote_actors r ON r.actor_uri = f.remote_actor_uri
         WHERE f.follow_kind = 'Accepted' AND ${match}`,
    ),
    // Mastodon purges the account's `list_accounts`, those of the requests it keeps too.
    d1PrepareTyped(
      db,
      sql`DELETE FROM account_list_remote_members WHERE outbound_follow_id IN (
           SELECT o.id FROM outbound_follows o JOIN remote_actors r ON r.actor_uri = o.actor_uri
           WHERE o.state = 'Requested' AND ${match}
         )`,
    ),
    d1PrepareTyped(
      db,
      sql`DELETE FROM outbound_follows WHERE state = 'Accepted' AND actor_uri IN (${matchingActors})`,
    ),
    d1PrepareTyped(
      db,
      sql`DELETE FROM remote_follows WHERE remote_actor_uri IN (${matchingActors})`,
    ),
  ];
  if (accountEvents.length === 0) {
    const removed = await runD1Batch(db, removals);
    return removed.map(() => []);
  }
  const written = await runD1Batch(db, [
    d1PrepareTyped(
      db,
      qb.insert(t.relationshipSeveranceEvents).values({
        id: eventId,
        type: input.type,
        targetName: input.targetName,
        purged: 0,
        createdAt: now,
      }),
    ),
    d1PrepareTyped(
      db,
      sql`INSERT INTO severed_relationships
           (id, event_id, local_account_id, remote_acct, direction, show_reblogs, notify, languages_json, created_at)
         SELECT o.id, ${eventId}, o.account_id, r.username || '@' || r.domain, 'active',
                o.reblogs, o.notify, o.languages_json, ${now}
         FROM outbound_follows o JOIN remote_actors r ON r.actor_uri = o.actor_uri
         WHERE o.state = 'Accepted' AND ${match}`,
    ),
    d1PrepareTyped(
      db,
      sql`INSERT INTO severed_relationships
           (id, event_id, local_account_id, remote_acct, direction, show_reblogs, notify, languages_json, created_at)
         SELECT f.id, ${eventId}, f.target_account_id, r.username || '@' || r.domain, 'passive',
                NULL, NULL, NULL, ${now}
         FROM remote_follows f JOIN remote_actors r ON r.actor_uri = f.remote_actor_uri
         WHERE f.follow_kind = 'Accepted' AND ${match}`,
    ),
    ...accountEvents.map(({ id, accountId }) =>
      d1PrepareTyped(
        db,
        qb.insert(t.accountSeveranceEvents).values({
          id: id,
          eventId: eventId,
          accountId: accountId,
          followersCount: sql`(SELECT COUNT(*) FROM severed_relationships
                WHERE event_id = ${eventId} AND local_account_id = ${accountId} AND direction = 'passive')`,
          followingCount: sql`(SELECT COUNT(*) FROM severed_relationships
                WHERE event_id = ${eventId} AND local_account_id = ${accountId} AND direction = 'active')`,
          createdAt: now,
        }),
      ),
    ),
    ...removals,
  ]);
  if (written.isErr()) {
    return err(written.error);
  }
  return findAccountSeveranceEvents(
    db,
    accountEvents.map(({ id }) => id),
  );
};

const ActorUriRowSchema = z.object({ actor_uri: z.string() });

/**
 * The next `limit` actors on `domain` (every port of it), as their account
 * domain or their URI's host, after `afterActorUri`
 * in URI order, that `accountId` follows or asks to follow, that follow or ask
 * to follow it, or that sent it a notification.
 */
export const listDomainPeers = async (
  db: D1Database,
  accountId: string,
  domain: Hostname,
  afterActorUri: string,
  limit: number,
): Promise<Result<string[], RepositoryError>> =>
  runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT DISTINCT actor_uri FROM (
           SELECT o.actor_uri
           FROM ${t.outboundFollows} o JOIN ${t.remoteActors} r ON r.actor_uri = o.actor_uri
           WHERE o.account_id = ${accountId} AND ${domain} IN (r.host, r.uri_host)
           UNION ALL
           SELECT f.remote_actor_uri
           FROM ${t.remoteFollows} f JOIN ${t.remoteActors} r ON r.actor_uri = f.remote_actor_uri
           WHERE f.target_account_id = ${accountId} AND ${domain} IN (r.host, r.uri_host)
           UNION ALL
           SELECT n.from_actor_uri
           FROM ${t.notifications} n JOIN ${t.remoteActors} r ON r.actor_uri = n.from_actor_uri
           WHERE n.account_id = ${accountId} AND ${domain} IN (r.host, r.uri_host)
         )
         WHERE actor_uri > ${afterActorUri}
         ORDER BY actor_uri LIMIT ${limit}`,
    ).all();
    return (results ?? []).flatMap((raw) => {
      const row = schemaResult(ActorUriRowSchema)(raw);
      return row.isOk() ? [row.value.actor_uri] : [];
    });
  });

/** One page of a severance recorded over several calls, for one local account. */
export type AccountSeverancePage = Readonly<{
  eventId: string;
  type: SeveranceType;
  targetName: string;
  accountId: string;
  actorUris: ReadonlyArray<string>;
}>;

/** A follow a page removed: the remote actor and the `Follow` activity's id, when known. */
export type RemovedFollow = Readonly<{ actorUri: string; followActivityId: string | null }>;

/** What a page removed, for the caller to federate: the `Undo`s and the `Reject`s to send. */
export type SeveredAccountPage = Readonly<{
  unfollowed: ReadonlyArray<RemovedFollow>;
  rejected: ReadonlyArray<RemovedFollow>;
}>;

const RemovedFollowRowSchema = z.object({
  actor_uri: z.string(),
  follow_activity_id: z.string().nullable(),
});

const removedFollows = (result: D1Result | undefined): RemovedFollow[] =>
  (result?.results ?? []).flatMap((raw) => {
    const row = schemaResult(RemovedFollowRowSchema)(raw);
    return row.isOk()
      ? [{ actorUri: row.value.actor_uri, followActivityId: row.value.follow_activity_id }]
      : [];
  });

/**
 * Remove the follows between `accountId` and `actorUris`, both ways and in
 * every state, and the account's notifications from them (Mastodon's
 * `clear_notifications!`). The account's own requests are withdrawn too,
 * where Mastodon keeps them: a later `Accept` would otherwise make a follow
 * the block forbids. The accepted follows, both ways, are recorded under
 * `eventId` in the same batch, so a follow is recorded exactly when it is
 * removed. The event is written with the first page that has a follow to
 * record, so a severance that only drops requests leaves none.
 */
export const severAccountPage = async (
  db: D1Database,
  page: AccountSeverancePage,
): Promise<Result<SeveredAccountPage, RepositoryError>> => {
  const now = nowIso();
  const actors = jsonStringArray(page.actorUris);
  const active = sql`FROM outbound_follows o JOIN remote_actors r ON r.actor_uri = o.actor_uri
     WHERE o.account_id = ${page.accountId} AND o.state = 'Accepted'
       AND o.actor_uri IN ${jsonValues(actors)}`;
  const passive = sql`FROM remote_follows f JOIN remote_actors r ON r.actor_uri = f.remote_actor_uri
     WHERE f.target_account_id = ${page.accountId} AND f.follow_kind = 'Accepted'
       AND f.remote_actor_uri IN ${jsonValues(actors)}`;
  const written = await runD1Batch(db, [
    d1PrepareTyped(
      db,
      sql`INSERT OR IGNORE INTO relationship_severance_events (id, type, target_name, purged, created_at)
         SELECT ${page.eventId}, ${page.type}, ${page.targetName}, 0, ${now}
         WHERE EXISTS (SELECT 1 ${active}) OR EXISTS (SELECT 1 ${passive})`,
    ),
    d1PrepareTyped(
      db,
      sql`INSERT INTO severed_relationships
           (id, event_id, local_account_id, remote_acct, direction, show_reblogs, notify, languages_json, created_at)
         SELECT o.id, ${page.eventId}, o.account_id, r.username || '@' || r.domain, 'active',
                o.reblogs, o.notify, o.languages_json, ${now}
         ${active}`,
    ),
    d1PrepareTyped(
      db,
      sql`INSERT INTO severed_relationships
           (id, event_id, local_account_id, remote_acct, direction, show_reblogs, notify, languages_json, created_at)
         SELECT f.id, ${page.eventId}, f.target_account_id, r.username || '@' || r.domain, 'passive',
                NULL, NULL, NULL, ${now}
         ${passive}`,
    ),
    d1PrepareTyped(
      db,
      qb
        .delete(t.outboundFollows)
        .where(
          and(
            eq(t.outboundFollows.accountId, page.accountId),
            inJsonList(t.outboundFollows.actorUri, actors),
          ),
        )
        .returning({
          actor_uri: t.outboundFollows.actorUri,
          follow_activity_id: t.outboundFollows.followActivityId,
        }),
    ),
    d1PrepareTyped(
      db,
      qb
        .delete(t.remoteFollows)
        .where(
          and(
            eq(t.remoteFollows.targetAccountId, page.accountId),
            inJsonList(t.remoteFollows.remoteActorUri, actors),
          ),
        )
        .returning({
          actor_uri: sql`${t.remoteFollows.remoteActorUri}`.as("actor_uri"),
          follow_activity_id: t.remoteFollows.followActivityId,
        }),
    ),
    d1PrepareTyped(
      db,
      qb
        .delete(t.notifications)
        .where(
          and(
            eq(t.notifications.accountId, page.accountId),
            inJsonList(t.notifications.fromActorUri, actors),
          ),
        ),
    ),
  ]);
  return written.map((results) => ({
    unfollowed: removedFollows(results[3]),
    rejected: removedFollows(results[4]),
  }));
};

/** One page of an actor's severance: the local accounts it covers. */
export type ActorSeverancePage = Readonly<{
  eventId: string;
  type: SeveranceType;
  targetName: string;
  actorUri: string;
  accountIds: ReadonlyArray<string>;
}>;

/** A follow an actor page removed: the local account and the `Follow` activity's id, when known. */
export type RemovedActorFollow = Readonly<{ accountId: string; followActivityId: string | null }>;

/** What an actor page removed and recorded, for the caller to notify and federate. */
export type SeveredActorPage = Readonly<{
  events: ReadonlyArray<AccountSeveranceEvent>;
  /** The page accounts' follows of the actor: each gets an `Undo(Follow)`. */
  unfollowed: ReadonlyArray<RemovedActorFollow>;
  /** The actor's follows of the page accounts: each gets a `Reject(Follow)`. */
  rejected: ReadonlyArray<RemovedActorFollow>;
}>;

const AccountIdsPageRowSchema = z.object({ account_id: z.string() });

/**
 * The next `limit` local accounts, by id after `afterAccountId`, that follow
 * `actorUri`, are followed by it, or have a request pending with it.
 */
export const listActorPeers = async (
  db: D1Database,
  actorUri: string,
  afterAccountId: string,
  limit: number,
): Promise<Result<string[], RepositoryError>> =>
  runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT account_id FROM (
           SELECT account_id FROM ${t.outboundFollows} WHERE actor_uri = ${actorUri}
           UNION
           SELECT target_account_id FROM ${t.remoteFollows} WHERE remote_actor_uri = ${actorUri}
         )
         WHERE account_id > ${afterAccountId}
         ORDER BY account_id LIMIT ${limit}`,
    ).all();
    return parseRows(AccountIdsPageRowSchema, results).map((row) => row.account_id);
  });

const ActorUriPageRowSchema = z.object({ actor_uri: z.string() });

/**
 * Up to `limit` actors an admin suspended before `before` that still have a
 * follow or request with a local account: a severance whose next page was
 * never queued, or whose job gave up.
 */
export const listStalledSuspendedActors = async (
  db: D1Database,
  before: string,
  limit: number,
): Promise<Result<string[], RepositoryError>> =>
  runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      qb
        .select({ actor_uri: t.remoteActorModeration.actorUri })
        .from(t.remoteActorModeration)
        .where(
          and(
            eq(t.remoteActorModeration.moderation, literal("Suspended")),
            lt(t.remoteActorModeration.updatedAt, before),
            or(
              sql`EXISTS (SELECT 1 FROM remote_follows f WHERE f.remote_actor_uri = ${t.remoteActorModeration.actorUri})`,
              sql`EXISTS (SELECT 1 FROM outbound_follows o WHERE o.actor_uri = ${t.remoteActorModeration.actorUri})`,
            ),
          ),
        )
        .limit(limit),
    ).all();
    return parseRows(ActorUriPageRowSchema, results).map((row) => row.actor_uri);
  });

const RemovedActorFollowRowSchema = z.object({
  account_id: z.string(),
  follow_activity_id: z.string().nullable(),
});

const removedActorFollows = (result: D1Result | undefined): RemovedActorFollow[] =>
  parseRows(RemovedActorFollowRowSchema, result?.results).map((row) => ({
    accountId: row.account_id,
    followActivityId: row.follow_activity_id,
  }));

/**
 * Remove the follows between `actorUri` and the page's local accounts, both
 * ways and in every state, and record the accepted ones under `eventId`, with
 * an account event for each account that lost one, all in one batch: a
 * follow is recorded exactly when it is removed. The event is written with
 * the first page that has a follow to record. Pending requests are removed
 * unrecorded. Unlike {@link severAccountPage}, it keeps the accounts'
 * notifications from the actor, as a suspension hides them.
 */
export const severActorPage = async (
  db: D1Database,
  page: ActorSeverancePage,
): Promise<Result<SeveredActorPage, RepositoryError>> => {
  const now = nowIso();
  const accounts = jsonStringArray(page.accountIds);
  const accountEvents = page.accountIds.map((accountId) => ({ id: newEntityId(), accountId }));
  const active = sql`FROM outbound_follows o JOIN remote_actors r ON r.actor_uri = o.actor_uri
     WHERE o.actor_uri = ${page.actorUri} AND o.state = 'Accepted'
       AND o.account_id IN ${jsonValues(accounts)}`;
  const passive = sql`FROM remote_follows f JOIN remote_actors r ON r.actor_uri = f.remote_actor_uri
     WHERE f.remote_actor_uri = ${page.actorUri} AND f.follow_kind = 'Accepted'
       AND f.target_account_id IN ${jsonValues(accounts)}`;
  const written = await runD1Batch(db, [
    d1PrepareTyped(
      db,
      sql`INSERT OR IGNORE INTO relationship_severance_events (id, type, target_name, purged, created_at)
         SELECT ${page.eventId}, ${page.type}, ${page.targetName}, 0, ${now}
         WHERE EXISTS (SELECT 1 ${active}) OR EXISTS (SELECT 1 ${passive})`,
    ),
    d1PrepareTyped(
      db,
      sql`INSERT INTO severed_relationships
           (id, event_id, local_account_id, remote_acct, direction, show_reblogs, notify, languages_json, created_at)
         SELECT o.id, ${page.eventId}, o.account_id, r.username || '@' || r.domain, 'active',
                o.reblogs, o.notify, o.languages_json, ${now}
         ${active}`,
    ),
    d1PrepareTyped(
      db,
      sql`INSERT INTO severed_relationships
           (id, event_id, local_account_id, remote_acct, direction, show_reblogs, notify, languages_json, created_at)
         SELECT f.id, ${page.eventId}, f.target_account_id, r.username || '@' || r.domain, 'passive',
                NULL, NULL, NULL, ${now}
         ${passive}`,
    ),
    d1PrepareTyped(
      db,
      sql`INSERT INTO ${t.accountSeveranceEvents}
           (id, event_id, account_id, followers_count, following_count, created_at)
         SELECT json_extract(e.value, '$.id'), ${page.eventId}, json_extract(e.value, '$.accountId'),
           (SELECT COUNT(*) FROM ${t.severedRelationships}
              WHERE event_id = ${page.eventId} AND local_account_id = json_extract(e.value, '$.accountId')
                AND direction = 'passive'),
           (SELECT COUNT(*) FROM ${t.severedRelationships}
              WHERE event_id = ${page.eventId} AND local_account_id = json_extract(e.value, '$.accountId')
                AND direction = 'active'),
           ${now}
         FROM json_each(${JSON.stringify(accountEvents)}) e
         WHERE EXISTS (SELECT 1 FROM ${t.severedRelationships}
                       WHERE event_id = ${page.eventId} AND local_account_id = json_extract(e.value, '$.accountId'))`,
    ),
    d1PrepareTyped(
      db,
      qb
        .delete(t.outboundFollows)
        .where(
          and(
            eq(t.outboundFollows.actorUri, page.actorUri),
            inJsonList(t.outboundFollows.accountId, accounts),
          ),
        )
        .returning({
          account_id: t.outboundFollows.accountId,
          follow_activity_id: t.outboundFollows.followActivityId,
        }),
    ),
    d1PrepareTyped(
      db,
      qb
        .delete(t.remoteFollows)
        .where(
          and(
            eq(t.remoteFollows.remoteActorUri, page.actorUri),
            inJsonList(t.remoteFollows.targetAccountId, accounts),
          ),
        )
        .returning({
          account_id: sql`${t.remoteFollows.targetAccountId}`.as("account_id"),
          follow_activity_id: t.remoteFollows.followActivityId,
        }),
    ),
  ]);
  if (written.isErr()) {
    return err(written.error);
  }
  const events = await findAccountSeveranceEvents(
    db,
    accountEvents.map(({ id }) => id),
  );
  return events.map((found) => ({
    events: found,
    unfollowed: removedActorFollows(written.value[4]),
    rejected: removedActorFollows(written.value[5]),
  }));
};

const EventRowSchema = z.object({
  id: z.string(),
  account_id: z.string(),
  type: SeveranceTypeSchema,
  target_name: z.string(),
  purged: z.number(),
  followers_count: z.number(),
  following_count: z.number(),
  created_at: z.string(),
});

const EVENT_SELECT = sql`SELECT a.id, a.account_id, e.type, e.target_name, e.purged,
       a.followers_count, a.following_count, a.created_at
FROM account_severance_events a
JOIN relationship_severance_events e ON e.id = a.event_id`;

const eventFromRow = (raw: unknown): AccountSeveranceEvent[] => {
  const row = schemaResult(EventRowSchema)(raw);
  return row.isOk()
    ? [
        {
          id: row.value.id,
          accountId: row.value.account_id,
          type: row.value.type,
          targetName: row.value.target_name,
          purged: row.value.purged !== 0,
          followersCount: row.value.followers_count,
          followingCount: row.value.following_count,
          createdAt: row.value.created_at,
        },
      ]
    : [];
};

/**
 * Close a severance recorded with {@link severAccountPage}: write the
 * account's event with its counts, once. It resolves to the event while the
 * account has no notification of it, for the caller to notify, so a retry
 * after a failed notification notifies again. It resolves to none when
 * nothing was recorded.
 */
export const finishAccountSeverance = async (
  db: D1Database,
  eventId: string,
  accountId: string,
): Promise<Result<AccountSeveranceEvent | undefined, RepositoryError>> => {
  const written = await runD1Batch(db, [
    d1PrepareTyped(
      db,
      sql`INSERT OR IGNORE INTO ${t.accountSeveranceEvents}
             (id, event_id, account_id, followers_count, following_count, created_at)
           SELECT ${newEntityId()}, ${eventId}, ${accountId},
             (SELECT COUNT(*) FROM ${t.severedRelationships}
                WHERE event_id = ${eventId} AND local_account_id = ${accountId} AND direction = 'passive'),
             (SELECT COUNT(*) FROM ${t.severedRelationships}
                WHERE event_id = ${eventId} AND local_account_id = ${accountId} AND direction = 'active'),
             ${nowIso()}
           WHERE EXISTS (SELECT 1 FROM ${t.severedRelationships} WHERE event_id = ${eventId} AND local_account_id = ${accountId})`,
    ),
    d1PrepareTyped(
      db,
      sql`${EVENT_SELECT}
           WHERE a.event_id = ${eventId} AND a.account_id = ${accountId}
             AND NOT EXISTS (
               SELECT 1 FROM notifications n
               WHERE n.account_id = a.account_id AND n.severance_event_id = a.id
             )`,
    ),
  ]);
  return written.map((results) => (results[1]?.results ?? []).flatMap(eventFromRow)[0]);
};

/** Account events by id (any account's), for notifications and the entity they carry. */
export const findAccountSeveranceEvents = async (
  db: D1Database,
  ids: ReadonlyArray<string>,
): Promise<Result<AccountSeveranceEvent[], RepositoryError>> =>
  runD1(async () => {
    if (ids.length === 0) {
      return [];
    }
    const { results } = await d1PrepareTyped(
      db,
      sql`${EVENT_SELECT} WHERE a.id IN ${jsonValues(jsonStringArray(ids))} ORDER BY a.id`,
    ).all();
    return (results ?? []).flatMap(eventFromRow);
  });

/** Most events `/severed_relationships` lists; the newest. Mastodon lists all of them. */
export const SEVERED_EVENTS_SHOWN = 200;

/** The account's events, newest first. */
export const listAccountSeveranceEvents = async (
  db: D1Database,
  accountId: string,
): Promise<Result<AccountSeveranceEvent[], RepositoryError>> =>
  runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      sql`${EVENT_SELECT} WHERE a.account_id = ${accountId} ORDER BY a.id DESC LIMIT ${SEVERED_EVENTS_SHOWN}`,
    ).all();
    return (results ?? []).flatMap(eventFromRow);
  });

/** One of the account's own events; another account's id reads as none. */
export const findOwnSeveranceEvent = async (
  db: D1Database,
  accountId: string,
  id: string,
): Promise<Result<AccountSeveranceEvent | undefined, RepositoryError>> =>
  runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      sql`${EVENT_SELECT} WHERE a.id = ${id} AND a.account_id = ${accountId}`,
    ).all();
    return (results ?? []).flatMap(eventFromRow)[0];
  });

const FollowRowSchema = z.object({
  remote_acct: z.string(),
  show_reblogs: z.number().nullable(),
  notify: z.number().nullable(),
  languages_json: z.string().nullable(),
});

/** The follows an account lost in an event on one side, newest first (Mastodon's `reorder(id: :desc)`). */
export const listSeveredFollows = async (
  db: D1Database,
  event: AccountSeveranceEvent,
  direction: SeveranceDirection,
): Promise<Result<SeveredFollow[], RepositoryError>> =>
  runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      qb
        .select({
          remote_acct: t.severedRelationships.remoteAcct,
          show_reblogs: t.severedRelationships.showReblogs,
          notify: t.severedRelationships.notify,
          languages_json: t.severedRelationships.languagesJson,
        })
        .from(t.severedRelationships)
        .innerJoin(
          t.accountSeveranceEvents,
          and(
            eq(t.accountSeveranceEvents.eventId, t.severedRelationships.eventId),
            eq(t.accountSeveranceEvents.accountId, t.severedRelationships.localAccountId),
          ),
        )
        .where(
          and(
            eq(t.accountSeveranceEvents.id, event.id),
            eq(t.severedRelationships.direction, direction === "following" ? "active" : "passive"),
          ),
        )
        .orderBy(desc(t.severedRelationships.id)),
    ).all();
    return (results ?? []).flatMap((raw) => {
      const row = schemaResult(FollowRowSchema)(raw);
      return row.isOk()
        ? [
            {
              acct: row.value.remote_acct,
              reblogs: row.value.show_reblogs !== 0,
              notify: row.value.notify === 1,
              languages: row.value.languages_json
                ? parseJsonColumn(z.array(z.string()), row.value.languages_json).unwrapOr([])
                : [],
            },
          ]
        : [];
    });
  });

/** Mastodon's `RelationshipSeveranceEvent` entity inside a `severed_relationships` notification. */
export const severanceEventDocument = (
  event: AccountSeveranceEvent,
): ApiAccountRelationshipSeveranceEventJSON => ({
  id: event.id,
  type: event.type,
  purged: event.purged,
  target_name: event.targetName,
  followers_count: event.followersCount,
  following_count: event.followingCount,
  created_at: event.createdAt,
});
