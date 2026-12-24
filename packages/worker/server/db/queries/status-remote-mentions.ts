import { and, eq, sql } from "drizzle-orm";
import { inJsonList, literal, notInJsonList, qb, statement } from "../builder";
import * as t from "../schema";

/**
 * Whether a local note mentions the remote actor, silently or not: what
 * Mastodon's `StatusPolicy#mention_exists?` reads.
 */
export const findStatusRemoteMention = statement<[statusId: string, actorUri: string]>(
  (statusId, actorUri) =>
    qb
      .select({ found: sql`1`.as("found") })
      .from(t.statusRemoteMentions)
      .where(
        and(
          eq(t.statusRemoteMentions.statusId, statusId),
          eq(t.statusRemoteMentions.actorUri, actorUri),
        ),
      ),
);

/**
 * A silent mention never replaces one the note already addressed them with.
 */
export const insertSilentStatusRemoteMentionsJson = statement<
  [statusId: string, actorUrisJson: string]
>(
  (
    statusId,
    actorUrisJson,
  ) => sql`INSERT OR IGNORE INTO ${t.statusRemoteMentions} (status_id, actor_uri, silent)
SELECT ${statusId}, value, 1 FROM json_each(${actorUrisJson}) ORDER BY key`,
);

/**
 * A real mention promotes a silent one. One statement however many actors,
 * in the order the note names them.
 */
export const insertStatusRemoteMentionsJson = statement<[statusId: string, actorUrisJson: string]>(
  (
    statusId,
    actorUrisJson,
  ) => sql`INSERT INTO ${t.statusRemoteMentions} (status_id, actor_uri, silent)
SELECT ${statusId}, value, 0 FROM json_each(${actorUrisJson}) WHERE true ORDER BY key
ON CONFLICT(status_id, actor_uri) DO UPDATE SET silent = 0`,
);

/**
 * Only the mentions a note shows: a silent one only lets the actor read it.
 */
export const listStatusRemoteMentions = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({
      status_id: t.statusRemoteMentions.statusId,
      actor_uri: t.statusRemoteMentions.actorUri,
    })
    .from(t.statusRemoteMentions)
    .where(
      and(
        inJsonList(t.statusRemoteMentions.statusId, idsJson),
        eq(t.statusRemoteMentions.silent, literal(0)),
      ),
    ),
);

/**
 * A remote actor a local note's edit no longer mentions keeps a silent
 * mention, as Mastodon's `ProcessMentionsService#assign_mentions!`.
 */
export const silenceStatusRemoteMentionsExcept = statement<
  [statusId: string, mentionedUrisJson: string]
>((statusId, mentionedUrisJson) =>
  qb
    .update(t.statusRemoteMentions)
    .set({ silent: 1 })
    .where(
      and(
        eq(t.statusRemoteMentions.statusId, statusId),
        eq(t.statusRemoteMentions.silent, literal(0)),
        notInJsonList(t.statusRemoteMentions.actorUri, mentionedUrisJson),
      ),
    ),
);
