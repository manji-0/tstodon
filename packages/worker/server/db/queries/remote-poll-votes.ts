import { and, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

/**
 * Nothing is written unless the poll is still open at $5, so a vote refused
 * for an ended poll leaves no row behind.
 */
export const insertRemotePollVoteOrIgnore = statement<
  [pollId: string, actorUri: string, optionIndex: number, objectUri: string, createdAt: string]
>(
  (
    pollId,
    actorUri,
    optionIndex,
    objectUri,
    createdAt,
  ) => sql`INSERT OR IGNORE INTO ${t.remotePollVotes} (poll_id, actor_uri, option_index, object_uri, created_at)
SELECT ${pollId}, ${actorUri}, ${optionIndex}, ${objectUri}, ${createdAt}
WHERE EXISTS (SELECT 1 FROM ${t.polls} WHERE id = ${pollId} AND expires_at > ${createdAt})`,
);

/**
 * undistributed: no `DistributePollUpdate` job has started since the vote was
 * counted, so the poll's `Update` does not carry it yet.
 */
export const listRemotePollVotesForActor = statement<[pollId: string, actorUri: string]>(
  (pollId, actorUri) =>
    qb
      .select({
        option_index: t.remotePollVotes.optionIndex,
        undistributed:
          sql`${t.remotePollVotes.createdAt} >= coalesce(${t.polls.updateDistributedAt}, '')`.as(
            "undistributed",
          ),
      })
      .from(t.remotePollVotes)
      .innerJoin(t.polls, eq(t.polls.id, t.remotePollVotes.pollId))
      .where(and(eq(t.remotePollVotes.pollId, pollId), eq(t.remotePollVotes.actorUri, actorUri))),
);
