import { and, asc, eq, gt, isNull, lt, lte, or, sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

/**
 * Record that the end of a local poll is queued for `at`, unless it already is.
 */
export const claimLocalPollEnd = (at: string, pollId: string, unlessAt: string) =>
  qb
    .update(t.polls)
    .set({ endQueuedAt: at })
    .where(and(eq(t.polls.id, pollId), sql`${t.polls.endQueuedAt} IS NOT ${unlessAt}`))
    .returning({ id: t.polls.id });

export const claimPollUpdate = (queuedAt: string, pollId: string, staleBefore: string) =>
  qb
    .update(t.polls)
    .set({ updateQueuedAt: queuedAt })
    .where(
      and(
        eq(t.polls.id, pollId),
        or(isNull(t.polls.updateQueuedAt), lt(t.polls.updateQueuedAt, staleBefore)),
      ),
    )
    .returning({ id: t.polls.id });

export const findLocalPollEndQueued = (pollId: string) =>
  qb.select({ end_queued_at: t.polls.endQueuedAt }).from(t.polls).where(eq(t.polls.id, pollId));

export const findPollById = (
  pollId: string,
) => sql`SELECT id, status_id, multiple, expires_at, options_json, hide_totals,
  (SELECT COUNT(*) FROM (
    SELECT account_id FROM ${t.pollVotes} WHERE poll_id = polls.id
    UNION
    SELECT actor_uri FROM ${t.remotePollVotes} WHERE poll_id = polls.id
  )) AS voters_count
FROM ${t.polls} WHERE id = ${pollId}`;

export const findPollByStatusId = (
  statusId: string,
) => sql`SELECT id, status_id, multiple, expires_at, options_json, hide_totals,
  (SELECT COUNT(*) FROM (
    SELECT account_id FROM ${t.pollVotes} WHERE poll_id = polls.id
    UNION
    SELECT actor_uri FROM ${t.remotePollVotes} WHERE poll_id = polls.id
  )) AS voters_count
FROM ${t.polls} WHERE status_id = ${statusId}`;

export const findPollVoteTarget = (pollId: string) =>
  qb
    .select({
      options_json: t.polls.optionsJson,
      expires_at: t.polls.expiresAt,
      multiple: t.polls.multiple,
      account_id: t.statuses.accountId,
    })
    .from(t.polls)
    .innerJoin(t.statuses, eq(t.statuses.id, t.polls.statusId))
    .where(eq(t.polls.id, pollId));

export const insertPoll = (
  id: string,
  statusId: string,
  multiple: number,
  expiresAt: string,
  optionsJson: string,
  hideTotals: number,
) =>
  qb.insert(t.polls).values({
    id: id,
    statusId: statusId,
    multiple: multiple,
    expiresAt: expiresAt,
    optionsJson: optionsJson,
    hideTotals: hideTotals,
  });

export const listExpiredUnnotifiedPolls = (now: string, limit: number) =>
  qb
    .select({ id: t.polls.id, status_id: t.polls.statusId, account_id: t.statuses.accountId })
    .from(t.polls)
    .innerJoin(t.statuses, eq(t.statuses.id, t.polls.statusId))
    .where(and(lte(t.polls.expiresAt, now), isNull(t.polls.expiryNotifiedAt)))
    .orderBy(asc(t.polls.expiresAt))
    .limit(limit);

export const markPollExpiryNotified = (notifiedAt: string, pollId: string) =>
  qb
    .update(t.polls)
    .set({ expiryNotifiedAt: notifiedAt })
    .where(and(eq(t.polls.id, pollId), isNull(t.polls.expiryNotifiedAt)));

/**
 * Set one option's tally to the number of its vote rows, local and remote.
 * Run in the batch that writes a vote: the count is taken where the row is
 * written, so two votes that read the poll at once both end up counted.
 * Nothing is written once the poll has ended at $3. D1 binds a number as a
 * real, hence the cast in the JSON path.
 */
export const recountPollOptionIfActive = (pollId: string, optionIndex: number, now: string) =>
  qb
    .update(t.polls)
    .set({
      optionsJson: sql`json_set(
  ${t.polls.optionsJson},
  '$[' || CAST(${optionIndex} AS INTEGER) || '].votesCount',
  (SELECT COUNT(*) FROM poll_votes WHERE poll_id = ${pollId} AND option_index = ${optionIndex})
  + (SELECT COUNT(*) FROM remote_poll_votes WHERE poll_id = ${pollId} AND option_index = ${optionIndex})
)`,
    })
    .where(and(eq(t.polls.id, pollId), gt(t.polls.expiresAt, now)));

export const releasePollUpdate = (pollId: string) =>
  qb.update(t.polls).set({ updateQueuedAt: null }).where(eq(t.polls.id, pollId));

export const replacePollOptions = (
  pollId: string,
  optionsJson: string,
  multiple: number,
  expiresAt: string,
  hideTotals: number,
) =>
  qb
    .update(t.polls)
    .set({
      optionsJson: optionsJson,
      multiple: multiple,
      expiresAt: expiresAt,
      hideTotals: hideTotals,
    })
    .where(eq(t.polls.id, pollId))
    .returning({ id: t.polls.id });

/**
 * Frees the poll's `Update` slot and records that a distribution started:
 * the votes counted before $2 are in it.
 */
export const startPollUpdate = (pollId: string, startedAt: string) =>
  qb
    .update(t.polls)
    .set({ updateQueuedAt: null, updateDistributedAt: startedAt })
    .where(eq(t.polls.id, pollId));
