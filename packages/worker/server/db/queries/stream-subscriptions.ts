import { and, eq, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const deleteStreamSubscription = statement<[hub: string, stream: string, param: string]>(
  (hub, stream, param) =>
    qb
      .delete(t.streamSubscriptions)
      .where(
        and(
          eq(t.streamSubscriptions.hub, hub),
          eq(t.streamSubscriptions.stream, stream),
          eq(t.streamSubscriptions.param, param),
        ),
      ),
);

/**
 * Whether any hub holds a stream a home fan-out (`user`, `list`) or a public
 * fan-out (`public*`, `hashtag*`) could reach.
 */
export const findStreamListeners = statement<[]>(
  () => sql`SELECT
  EXISTS (SELECT 1 FROM ${t.streamSubscriptions} WHERE stream IN ('user', 'list')) AS home,
  EXISTS (
    SELECT 1 FROM ${t.streamSubscriptions} WHERE stream LIKE 'public%' OR stream LIKE 'hashtag%'
  ) AS public`,
);

export const insertStreamSubscription = statement<[hub: string, stream: string, param: string]>(
  (hub, stream, param) =>
    sql`INSERT OR IGNORE INTO ${t.streamSubscriptions} (hub, stream, param) VALUES (${hub}, ${stream}, ${param})`,
);

export const listHubStreamSubscriptions = statement<[streamsJson: string, hubsJson: string]>(
  (streamsJson, hubsJson) =>
    qb
      .select({
        hub: t.streamSubscriptions.hub,
        stream: t.streamSubscriptions.stream,
        param: t.streamSubscriptions.param,
      })
      .from(t.streamSubscriptions)
      .where(
        and(
          inJsonList(t.streamSubscriptions.hub, hubsJson),
          inJsonList(t.streamSubscriptions.stream, streamsJson),
        ),
      ),
);

/**
 * The public and hashtag subscriptions of the next page of hubs after
 * `afterHub`. A hashtag subscription is kept when the entry is indexed under
 * its tag, as a remote or a local status, or always with `anyTag`.
 */
export const listPublicStreamSubscriptions = statement<
  [entryId: string, afterHub: string, limit: number, anyTag: number]
>(
  (entryId, afterHub, limit, anyTag) => sql`WITH wanted AS (
  SELECT s.hub, s.stream, s.param FROM ${t.streamSubscriptions} s
  WHERE s.hub > ${afterHub} AND (
    s.stream LIKE 'public%'
    OR (s.stream LIKE 'hashtag%' AND (
      ${anyTag} = 1
      OR EXISTS (SELECT 1 FROM ${t.remoteStatusTags} t WHERE t.status_id = ${entryId} AND t.tag = s.param)
      OR EXISTS (SELECT 1 FROM ${t.localStatusTags} t WHERE t.status_id = ${entryId} AND t.tag = s.param)
    ))
  )
),
hubs AS (SELECT DISTINCT hub FROM wanted ORDER BY hub LIMIT ${limit})
SELECT hub, stream, param FROM wanted WHERE hub IN (SELECT hub FROM hubs) ORDER BY hub`,
);
