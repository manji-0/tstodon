import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { inJsonList, literal, qb, statement } from "../builder";
import * as t from "../schema";

export const claimRemotePollExpiryNotice = statement<
  [notifiedAt: string, statusId: string, accountId: string]
>((notifiedAt, statusId, accountId) =>
  qb
    .update(t.remotePollOwnVotes)
    .set({ expiryNotifiedAt: sql`${notifiedAt}` })
    .where(
      and(
        eq(t.remotePollOwnVotes.statusId, statusId),
        eq(t.remotePollOwnVotes.accountId, accountId),
        isNull(t.remotePollOwnVotes.expiryNotifiedAt),
      ),
    ),
);

export const insertRemotePollOwnVote = statement<
  [statusId: string, accountId: string, choiceIndex: number, activityId: string, createdAt: string]
>(
  (
    statusId,
    accountId,
    choiceIndex,
    activityId,
    createdAt,
  ) => sql`INSERT OR IGNORE INTO ${t.remotePollOwnVotes} (status_id, account_id, choice_index, activity_id, created_at)
VALUES (${statusId}, ${accountId}, ${choiceIndex}, ${activityId}, ${createdAt})`,
);

/**
 * Local accounts that voted on a remote poll which has ended and have not been told yet.
 */
export const listEndedRemotePollVoters = statement<[now: string, limit: number]>((now, limit) =>
  qb
    .selectDistinct({
      status_id: t.remotePollOwnVotes.statusId,
      account_id: t.remotePollOwnVotes.accountId,
      actor_uri: t.remoteStatuses.actorUri,
    })
    .from(t.remotePollOwnVotes)
    .innerJoin(t.remoteStatuses, eq(t.remoteStatuses.id, t.remotePollOwnVotes.statusId))
    .where(
      and(
        isNull(t.remotePollOwnVotes.expiryNotifiedAt),
        sql`json_extract(${t.remoteStatuses.pollJson}, '$.ends.at') <= ${now}`,
      ),
    )
    .orderBy(asc(t.remotePollOwnVotes.statusId), asc(t.remotePollOwnVotes.accountId))
    .limit(limit),
);

/**
 * The viewer's own votes plus every account's still-optimistic ones, for a page of statuses.
 */
export const listRemotePollVotes = statement<[viewerId: string, statusIdsJson: string]>(
  (viewerId, statusIdsJson) =>
    qb
      .select({
        status_id: t.remotePollOwnVotes.statusId,
        account_id: t.remotePollOwnVotes.accountId,
        choice_index: t.remotePollOwnVotes.choiceIndex,
        optimistic: t.remotePollOwnVotes.optimistic,
      })
      .from(t.remotePollOwnVotes)
      .where(
        and(
          inJsonList(t.remotePollOwnVotes.statusId, statusIdsJson),
          or(
            eq(t.remotePollOwnVotes.optimistic, literal(1)),
            eq(t.remotePollOwnVotes.accountId, viewerId),
          ),
        ),
      )
      .orderBy(
        asc(t.remotePollOwnVotes.statusId),
        asc(t.remotePollOwnVotes.accountId),
        asc(t.remotePollOwnVotes.choiceIndex),
      ),
);

export const settleRemotePollOwnVotes = statement<[statusId: string]>((statusId) =>
  qb
    .update(t.remotePollOwnVotes)
    .set({ optimistic: 0 })
    .where(
      and(
        eq(t.remotePollOwnVotes.statusId, statusId),
        eq(t.remotePollOwnVotes.optimistic, literal(1)),
      ),
    ),
);
