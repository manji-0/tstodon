import { schemaResult, warmSchemas } from "@tstodon/core";
import { PollBallot, type VoteError } from "@tstodon/domain";
import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import { nowIso } from "./clock";
import { jsonStringArray, type RepositoryError, runD1, runD1Batch, sqlInJsonEach } from "./d1";
import { newEntityId } from "./ids";
import { parseJsonColumn } from "./json-column";
import { foundRow, parseRows, type StoredRowInvalid } from "./d1";
import { d1PrepareTyped, queryTyped, runTyped, type TypedSqlLike } from "./typed-sql";
import {
  claimLocalPollExpiryNotice as claimLocalPollExpiryNoticeSql,
  claimPollUpdate as claimPollUpdateSql,
  findPollById as findPollByIdSql,
  findPollByStatusId as findPollByStatusIdSql,
  findPollVoteTarget as findPollVoteTargetSql,
  insertPoll as insertPollSql,
  insertPollVoteOrIgnore as insertPollVoteOrIgnoreSql,
  insertRemotePollVoteOrIgnore as insertRemotePollVoteOrIgnoreSql,
  listEndedLocalPollVoters as listEndedLocalPollVotersSql,
  listExpiredUnnotifiedPolls as listExpiredUnnotifiedPollsSql,
  listPollVotesForAccount as listPollVotesForAccountSql,
  listRemotePollVotesForActor as listRemotePollVotesForActorSql,
  markPollExpiryNotified as markPollExpiryNotifiedSql,
  releasePollUpdate as releasePollUpdateSql,
  replacePollOptions as replacePollOptionsSql,
  startPollUpdate as startPollUpdateSql,
  recountPollOptionIfActive as recountPollOptionIfActiveSql,
  updateStatusPollId as updateStatusPollIdSql,
} from "./generated/prisma/sql";

const OptionIndexRow = z.object({ option_index: z.number() });
const NullableIdRow = z.object({ id: z.string().nullable() });

export const PollOptionSchema = z.object({
  title: z.string(),
  votesCount: z.number().int().nonnegative(),
});

export const PollOptionsSchema = z.array(PollOptionSchema);

export const ViewerVoteRow = z.object({ poll_id: z.string(), option_index: z.number() });
const PollRowSchema = z.object({
  id: z.string().min(1),
  status_id: z.string().min(1),
  multiple: z.number(),
  expires_at: z.string().min(1),
  options_json: z.string().min(1),
  hide_totals: z.number(),
  voters_count: z.number(),
});

export const ExpiredPollTargetRowSchema = z.object({
  id: z.string().min(1),
  status_id: z.string().min(1),
  account_id: z.string().min(1),
});

export const PollVoteTargetRowSchema = z.object({
  options_json: z.string().min(1),
  expires_at: z.string().min(1),
  multiple: z.number(),
  /** The poll's author. */
  account_id: z.string().min(1),
});

warmSchemas([PollVoteTargetRowSchema]);

export type PollOption = Readonly<{ title: string; votesCount: number }>;

export type PollRecord = Readonly<{
  id: string;
  statusId: string;
  multiple: boolean;
  expiresAt: string;
  hideTotals: boolean;
  options: ReadonlyArray<PollOption>;
  /** Distinct accounts that voted, local and remote. */
  votersCount: number;
  votedIndexes: ReadonlyArray<number>;
}>;

export type PollRow = z.infer<typeof PollRowSchema>;

export const insertPoll = async (
  db: D1Database,
  input: {
    statusId: string;
    multiple: boolean;
    expiresAt: string;
    options: ReadonlyArray<string>;
    hideTotals?: boolean;
  },
): Promise<Result<string, RepositoryError>> => {
  const id = newEntityId();
  const batched = await runD1Batch(db, [
    d1PrepareTyped(
      db,
      insertPollSql(
        id,
        input.statusId,
        input.multiple ? 1 : 0,
        input.expiresAt,
        JSON.stringify(input.options.map((title) => ({ title, votesCount: 0 }))),
        input.hideTotals ? 1 : 0,
      ),
    ),
    d1PrepareTyped(db, updateStatusPollIdSql(id, input.statusId)),
  ]);
  if (batched.isErr()) {
    return err(batched.error);
  }
  return ok(id);
};

const pollFromRow = async (
  db: D1Database,
  row: PollRow,
  viewerId: string | undefined,
): Promise<Result<PollRecord, RepositoryError | StoredRowInvalid>> => {
  const options = parseJsonColumn(PollOptionsSchema, row.options_json);
  if (options.isErr()) {
    return err({ kind: "StoredRowInvalid", id: row.id, fault: "Values" });
  }
  const votes = viewerId
    ? await runD1(async () =>
        queryTyped(db, listPollVotesForAccountSql(row.id, viewerId), OptionIndexRow),
      )
    : ok<{ option_index: number }[]>([]);
  if (votes.isErr()) {
    return err(votes.error);
  }
  return ok({
    id: row.id,
    statusId: row.status_id,
    multiple: row.multiple === 1,
    expiresAt: row.expires_at,
    hideTotals: row.hide_totals === 1,
    options: options.value,
    votersCount: row.voters_count,
    votedIndexes: votes.value.map((vote) => vote.option_index),
  });
};

/** What a read of one stored poll gives: the poll, none, or a row that is no poll. */
type PollRead = Result<PollRecord | undefined, RepositoryError | StoredRowInvalid>;

/** The poll of the first row of `typed`; `id` names a row whose shape does not parse. */
const loadPoll = async (
  db: D1Database,
  typed: TypedSqlLike,
  id: string,
  viewerId: string | undefined,
): Promise<PollRead> => {
  const queried = await runD1(async () => (await queryTyped(db, typed, z.unknown()))[0]);
  if (queried.isErr()) {
    return err(queried.error);
  }
  if (queried.value === undefined) {
    return ok(undefined);
  }
  const row = schemaResult(PollRowSchema)(queried.value);
  return row.isErr()
    ? err({ kind: "StoredRowInvalid", id, fault: "Shape" })
    : pollFromRow(db, row.value, viewerId);
};

/**
 * The poll of a status, for a caller that tells a row that does not read as
 * a poll from a failed read (see `readStatusById`).
 */
export const readPollByStatusId = (
  db: D1Database,
  statusId: string,
  viewerId: string | undefined,
): Promise<PollRead> => loadPoll(db, findPollByStatusIdSql(statusId), statusId, viewerId);

export const findPollByStatusId = async (
  db: D1Database,
  statusId: string,
  viewerId: string | undefined,
): Promise<Result<PollRecord | undefined, RepositoryError>> =>
  foundRow(await readPollByStatusId(db, statusId, viewerId));

/** The poll a note federates with its `Question`, or undefined for a plain note. */
export const loadNotePoll = async (
  db: D1Database,
  statusId: string,
): Promise<PollRecord | undefined> =>
  (await findPollByStatusId(db, statusId, undefined)).unwrapOr(undefined);

/** A poll's question and settings as an edit leaves them. */
type PollQuestion = Readonly<{
  pollId: string;
  options: ReadonlyArray<string>;
  multiple: boolean;
  expiresAt: string;
  hideTotals: boolean;
}>;

/**
 * Replace a poll's options and settings and remove its votes, as Mastodon's
 * `Poll#reset_votes!`: votes for the old question do not count for the new
 * one. The poll ends, and tells its author, at its new time.
 */
export const replacePollQuestion = async (
  db: D1Database,
  input: PollQuestion,
): Promise<Result<void, RepositoryError>> =>
  (
    await runD1Batch(db, [
      db.prepare("DELETE FROM poll_votes WHERE poll_id = ?").bind(input.pollId),
      db.prepare("DELETE FROM remote_poll_votes WHERE poll_id = ?").bind(input.pollId),
      d1PrepareTyped(
        db,
        replacePollOptionsSql(
          input.pollId,
          JSON.stringify(input.options.map((title) => ({ title, votesCount: 0 }))),
          input.multiple ? 1 : 0,
          input.expiresAt,
          input.hideTotals ? 1 : 0,
        ),
      ),
      db.prepare("UPDATE polls SET expiry_notified_at = NULL WHERE id = ?").bind(input.pollId),
    ])
  ).map(() => undefined);

/**
 * Give a poll whose question stays a new end time and `hide_totals`. Its
 * votes stay, and each voter is told again when it ends at the new time.
 */
export const renewPoll = async (
  db: D1Database,
  input: Pick<PollQuestion, "pollId" | "expiresAt" | "hideTotals">,
): Promise<Result<void, RepositoryError>> =>
  (
    await runD1Batch(db, [
      db
        .prepare(
          "UPDATE polls SET expires_at = ?, hide_totals = ?, expiry_notified_at = NULL WHERE id = ?",
        )
        .bind(input.expiresAt, input.hideTotals ? 1 : 0, input.pollId),
      db
        .prepare("UPDATE poll_votes SET expiry_notified_at = NULL WHERE poll_id = ?")
        .bind(input.pollId),
    ])
  ).map(() => undefined);

/** Remove a note's poll and its votes. */
export const deletePoll = async (
  db: D1Database,
  pollId: string,
): Promise<Result<void, RepositoryError>> =>
  (
    await runD1Batch(db, [
      // By the poll's note: `statuses.poll_id` has no index.
      db
        .prepare(
          "UPDATE statuses SET poll_id = NULL WHERE id IN (SELECT status_id FROM polls WHERE id = ?)",
        )
        .bind(pollId),
      db.prepare("DELETE FROM poll_votes WHERE poll_id = ?").bind(pollId),
      db.prepare("DELETE FROM remote_poll_votes WHERE poll_id = ?").bind(pollId),
      db.prepare("DELETE FROM polls WHERE id = ?").bind(pollId),
    ])
  ).map(() => undefined);

export const findPollsByStatusIds = async (
  db: D1Database,
  statusIds: ReadonlyArray<string>,
  viewerId: string | undefined,
): Promise<Result<Map<string, PollRecord>, RepositoryError>> => {
  const unique = [...new Set(statusIds.filter((id) => id.length > 0))];
  if (unique.length === 0) {
    return ok(new Map<string, PollRecord>());
  }
  const idsJson = jsonStringArray(unique);
  // The polls and the viewer's own votes on them in one round trip.
  const batched = await runD1Batch(db, [
    db
      .prepare(
        `SELECT id, status_id, multiple, expires_at, options_json, hide_totals,
           (SELECT COUNT(*) FROM (
             SELECT account_id FROM poll_votes WHERE poll_id = polls.id
             UNION
             SELECT actor_uri FROM remote_poll_votes WHERE poll_id = polls.id
           )) AS voters_count
         FROM polls WHERE status_id ${sqlInJsonEach()}`,
      )
      .bind(idsJson),
    ...(viewerId
      ? [
          db
            .prepare(
              `SELECT poll_id, option_index FROM poll_votes
               WHERE account_id = ?
                 AND poll_id IN (SELECT id FROM polls WHERE status_id ${sqlInJsonEach()})`,
            )
            .bind(viewerId, idsJson),
        ]
      : []),
  ]);
  if (batched.isErr()) {
    return err(batched.error);
  }
  const [polls, viewerVoteRows] = batched.value;
  const rows = parseRows(PollRowSchema, polls?.results);
  if (rows.length === 0) {
    return ok(new Map<string, PollRecord>());
  }
  const viewerVotes = parseRows(ViewerVoteRow, viewerVoteRows?.results);
  const votesByPoll = new Map(
    [...Map.groupBy(viewerVotes, (vote) => vote.poll_id)].map(([pollId, votes]) => [
      pollId,
      votes.map((vote) => vote.option_index),
    ]),
  );
  return ok(
    new Map(
      rows.flatMap((row): [string, PollRecord][] => {
        const options = parseJsonColumn(PollOptionsSchema, row.options_json);
        return options.isErr()
          ? []
          : [
              [
                row.status_id,
                {
                  id: row.id,
                  statusId: row.status_id,
                  multiple: row.multiple === 1,
                  expiresAt: row.expires_at,
                  hideTotals: row.hide_totals === 1,
                  options: options.value,
                  votersCount: row.voters_count,
                  votedIndexes: votesByPoll.get(row.id) ?? [],
                },
              ],
            ];
      }),
    ),
  );
};

export const findPollById = async (
  db: D1Database,
  pollId: string,
  viewerId: string | undefined,
): Promise<Result<PollRecord | undefined, RepositoryError>> =>
  foundRow(await loadPoll(db, findPollByIdSql(pollId), pollId, viewerId));

/** Why a local account's ballot on a local poll is not counted. */
export type PollVoteRefusal =
  | Readonly<{ kind: "PollNotFound" }>
  | Readonly<{ kind: "VoteInvalid"; errors: ReadonlyArray<VoteError> }>;

const invalid = (errors: ReadonlyArray<VoteError>): PollVoteRefusal => ({
  kind: "VoteInvalid",
  errors,
});

/**
 * Count a local account's ballot on a local poll, as Mastodon's
 * `VoteService`: a ballot with no choice is no vote, and a ballot with a
 * vote `VoteValidator` refuses (`PollBallot`) writes nothing.
 */
export const votePoll = async (
  db: D1Database,
  pollId: string,
  accountId: string,
  choices: ReadonlyArray<number>,
): Promise<Result<void, PollVoteRefusal | RepositoryError>> => {
  const queried = await runD1(async () => {
    return queryTyped(db, findPollVoteTargetSql(pollId), PollVoteTargetRowSchema);
  });
  if (queried.isErr()) {
    return err(queried.error);
  }
  const target = queried.value[0];
  if (!target) {
    return err({ kind: "PollNotFound" });
  }
  if (choices.length === 0) {
    return ok(undefined);
  }
  const options = parseJsonColumn(PollOptionsSchema, target.options_json);
  if (options.isErr()) {
    return err(options.error);
  }
  const earlier = await runD1(async () =>
    queryTyped(db, listPollVotesForAccountSql(pollId, accountId), OptionIndexRow),
  );
  if (earlier.isErr()) {
    return err(earlier.error);
  }
  const multiple = target.multiple !== 0;
  const errors = PollBallot.errors(
    {
      multiple,
      optionCount: options.value.length,
      expired: Date.parse(target.expires_at) <= Date.now(),
      ownPoll: target.account_id === accountId,
    },
    earlier.value.map((row) => row.option_index),
    choices,
  );
  if (errors.length > 0) {
    return err(invalid(errors));
  }
  const now = nowIso();
  // Each tally is counted from the vote rows in the batch that writes them
  // (`recountPollOptionIfActive`): a tally computed from the options read
  // above would drop a vote another request wrote in between.
  const batched = await runD1Batch(db, [
    ...choices.map((choice) =>
      d1PrepareTyped(
        db,
        insertPollVoteOrIgnoreSql(pollId, accountId, choice, now, multiple ? 0 : 1),
      ),
    ),
    ...choices.map((choice) =>
      d1PrepareTyped(db, recountPollOptionIfActiveSql(pollId, choice, now)),
    ),
  ]);
  if (batched.isErr()) {
    return err(batched.error);
  }
  if ((batched.value.at(-1)?.meta.changes ?? 0) === 0) {
    return err(invalid(["Expired"]));
  }
  // The insert refuses what `PollBallot` would have, had it read the vote
  // another request of this account wrote in between.
  const stored = batched.value.slice(0, choices.length);
  return stored.some((insert) => insert.meta.changes === 0)
    ? err(invalid(["AlreadyVoted"]))
    : ok(undefined);
};

/**
 * What became of a vote a remote account cast on a local poll. A vote that
 * was already counted is `Undistributed` while no poll update has started
 * since (its delivery failed before one was queued), else `Duplicate`.
 */
export type RemotePollVoteOutcome = Readonly<{
  kind: "Recorded" | "Expired" | "UnknownOption" | "Undistributed" | "Duplicate" | "AlreadyVoted";
}>;

const RemotePollVoteRow = z.object({ option_index: z.number(), undistributed: z.number() });

/**
 * Count a remote account's vote for the option titled `title`. As for a local
 * voter, a single-choice poll takes one option per account and a multiple-choice
 * poll one vote per option; Mastodon sends one `Create` per chosen option.
 */
export const recordRemotePollVote = async (
  db: D1Database,
  poll: PollRecord,
  vote: Readonly<{ actorUri: string; objectUri: string; title: string }>,
): Promise<Result<RemotePollVoteOutcome, RepositoryError>> => {
  if (Date.parse(poll.expiresAt) <= Date.now()) {
    return ok({ kind: "Expired" });
  }
  const choice = poll.options.findIndex((option) => option.title === vote.title);
  const chosen = poll.options[choice];
  if (!chosen) {
    return ok({ kind: "UnknownOption" });
  }
  const earlier = await runD1(async () =>
    queryTyped(db, listRemotePollVotesForActorSql(poll.id, vote.actorUri), RemotePollVoteRow),
  );
  if (earlier.isErr()) {
    return err(earlier.error);
  }
  const counted = earlier.value.find((row) => row.option_index === choice);
  if (counted) {
    return ok({ kind: counted.undistributed === 1 ? "Undistributed" : "Duplicate" });
  }
  if (!poll.multiple && earlier.value.length > 0) {
    return ok({ kind: "AlreadyVoted" });
  }
  const now = nowIso();
  // `poll` was read before this vote and may be behind another delivery's
  // write (Mastodon sends the options of one ballot at once), so the tally is
  // counted from the vote rows, not from `poll.options`.
  const batched = await runD1Batch(db, [
    d1PrepareTyped(
      db,
      insertRemotePollVoteOrIgnoreSql(poll.id, vote.actorUri, choice, vote.objectUri, now),
    ),
    d1PrepareTyped(db, recountPollOptionIfActiveSql(poll.id, choice, now)),
  ]);
  if (batched.isErr()) {
    return err(batched.error);
  }
  const updated = batched.value[1];
  return ok({ kind: (updated?.meta.changes ?? 0) === 0 ? "Expired" : "Recorded" });
};

export type ExpiredPollTarget = Readonly<{
  id: string;
  statusId: string;
  accountId: string;
}>;

export const listExpiredUnnotifiedPolls = async (
  db: D1Database,
  now: string,
  limit: number,
): Promise<Result<ExpiredPollTarget[], RepositoryError>> =>
  runD1(async () => {
    const results = await queryTyped(
      db,
      listExpiredUnnotifiedPollsSql(now, limit),
      ExpiredPollTargetRowSchema,
    );
    return results.map((row) => ({
      id: row.id,
      statusId: row.status_id,
      accountId: row.account_id,
    }));
  });

/**
 * Mark the poll's end as announced, and the author's own votes on it with it
 * (the author is told as the author); true for the one caller that marked it.
 */
export const markPollExpiryNotified = async (
  db: D1Database,
  poll: ExpiredPollTarget,
  notifiedAt: string,
): Promise<Result<boolean, RepositoryError>> => {
  const batched = await runD1Batch(db, [
    d1PrepareTyped(db, markPollExpiryNotifiedSql(notifiedAt, poll.id)),
    d1PrepareTyped(db, claimLocalPollExpiryNoticeSql(notifiedAt, poll.id, poll.accountId)),
  ]);
  return batched.map((results) => (results[0]?.meta.changes ?? 0) > 0);
};

/** A local account other than the author that voted on a local poll which has since ended. */
export type EndedLocalPollVoter = Readonly<{
  kind: "LocalPollVoter";
  pollId: string;
  statusId: string;
  accountId: string;
  authorId: string;
}>;

const EndedLocalPollVoterRow = z.object({
  poll_id: z.string(),
  status_id: z.string(),
  account_id: z.string(),
  author_id: z.string(),
});

/** Voters of local polls that ended by `now` and have not been told. */
export const listEndedLocalPollVoters = async (
  db: D1Database,
  now: string,
  limit: number,
): Promise<Result<EndedLocalPollVoter[], RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(
      db,
      listEndedLocalPollVotersSql(now, limit),
      EndedLocalPollVoterRow,
    );
    return rows.map((row) => ({
      kind: "LocalPollVoter" as const,
      pollId: row.poll_id,
      statusId: row.status_id,
      accountId: row.account_id,
      authorId: row.author_id,
    }));
  });

/** Mark the voter as told; true for the one caller that marked it, so each voter is told once. */
export const claimLocalPollExpiryNotice = async (
  db: D1Database,
  notifiedAt: string,
  voter: EndedLocalPollVoter,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const result = await runTyped(
      db,
      claimLocalPollExpiryNoticeSql(notifiedAt, voter.pollId, voter.accountId),
    );
    return (result.meta.changes ?? 0) > 0;
  });

/**
 * Take the poll's single `Update` slot. True when this caller took it and must
 * queue the job; false when a job is already queued for the poll.
 */
/**
 * A claim older than this is taken over: its job was lost (dropped after its
 * retries, or the release failed), and keeping it would stop every later Update.
 */
const POLL_UPDATE_CLAIM_TTL_MS = 10 * 60 * 1000;

export const claimPollUpdate = async (
  db: D1Database,
  pollId: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const now = Date.now();
    const rows = await queryTyped(
      db,
      claimPollUpdateSql(
        new Date(now).toISOString(),
        pollId,
        new Date(now - POLL_UPDATE_CLAIM_TTL_MS).toISOString(),
      ),
      NullableIdRow,
    );
    return rows.length > 0;
  });

/** Free the poll's `Update` slot so the next vote queues a fresh job. */
export const releasePollUpdate = async (db: D1Database, pollId: string): Promise<void> => {
  await runTyped(db, releasePollUpdateSql(pollId));
};

/**
 * Free the poll's `Update` slot as its job starts, and record the start: the
 * votes counted before it are in the `Update` the job sends.
 */
export const startPollUpdate = async (db: D1Database, pollId: string): Promise<void> => {
  await runTyped(db, startPollUpdateSql(pollId, nowIso()));
};

// Module-init compile so Workers startup `new Function` installs fast paths before requests.
warmSchemas([PollOptionSchema, PollOptionsSchema, PollRowSchema, ExpiredPollTargetRowSchema]);
