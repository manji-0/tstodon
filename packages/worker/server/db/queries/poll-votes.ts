import { and, asc, eq, isNull, lte, ne, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const claimLocalPollExpiryNotice = statement<
  [notifiedAt: string, pollId: string, accountId: string]
>((notifiedAt, pollId, accountId) =>
  qb
    .update(t.pollVotes)
    .set({ expiryNotifiedAt: sql`${notifiedAt}` })
    .where(
      and(
        eq(t.pollVotes.pollId, pollId),
        eq(t.pollVotes.accountId, accountId),
        isNull(t.pollVotes.expiryNotifiedAt),
      ),
    ),
);

/**
 * Nothing is written unless the poll is still open at $4, so a vote refused
 * for an ended poll leaves no row behind. With $5 = 1 (a single-choice poll)
 * nothing is written for an account that has a vote on the poll: two requests
 * that both found no earlier vote cannot each store a different option. A
 * vote for an option the account already chose is ignored by the primary key.
 */
export const insertPollVoteOrIgnore = statement<
  [pollId: string, accountId: string, optionIndex: number, createdAt: string, single: number]
>(
  (
    pollId,
    accountId,
    optionIndex,
    createdAt,
    single,
  ) => sql`INSERT OR IGNORE INTO ${t.pollVotes} (poll_id, account_id, option_index, created_at)
SELECT ${pollId}, ${accountId}, ${optionIndex}, ${createdAt}
WHERE EXISTS (SELECT 1 FROM ${t.polls} WHERE id = ${pollId} AND expires_at > ${createdAt})
  AND (
    ${single} = 0
    OR NOT EXISTS (SELECT 1 FROM ${t.pollVotes} WHERE poll_id = ${pollId} AND account_id = ${accountId})
  )`,
);

/**
 * Local accounts that voted on a local poll which has ended and have not been
 * told yet. The author is told as the author, not as a voter.
 */
export const listEndedLocalPollVoters = statement<[now: string, limit: number]>((now, limit) =>
  qb
    .selectDistinct({
      poll_id: t.pollVotes.pollId,
      status_id: t.polls.statusId,
      account_id: t.pollVotes.accountId,
      author_id: sql`${t.statuses.accountId}`.as("author_id"),
    })
    .from(t.pollVotes)
    .innerJoin(t.polls, eq(t.polls.id, t.pollVotes.pollId))
    .innerJoin(t.statuses, eq(t.statuses.id, t.polls.statusId))
    .where(
      and(
        isNull(t.pollVotes.expiryNotifiedAt),
        lte(t.polls.expiresAt, now),
        ne(t.pollVotes.accountId, t.statuses.accountId),
      ),
    )
    .orderBy(asc(t.pollVotes.pollId), asc(t.pollVotes.accountId))
    .limit(limit),
);

export const listPollVotesForAccount = statement<[pollId: string, accountId: string]>(
  (pollId, accountId) =>
    qb
      .select({ option_index: t.pollVotes.optionIndex })
      .from(t.pollVotes)
      .where(and(eq(t.pollVotes.pollId, pollId), eq(t.pollVotes.accountId, accountId))),
);
