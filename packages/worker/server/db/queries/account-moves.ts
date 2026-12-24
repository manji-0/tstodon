import { and, eq, isNull, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const cancelAccountMove = statement<[accountId: string, cancelledAt: string]>(
  (accountId, cancelledAt) =>
    qb
      .update(t.accountMoves)
      .set({ cancelledAt: sql`${cancelledAt}` })
      .where(and(eq(t.accountMoves.accountId, accountId), isNull(t.accountMoves.cancelledAt)))
      .returning({ account_id: t.accountMoves.accountId }),
);

export const claimAccountMove = statement<
  [
    accountId: string,
    acct: string,
    targetUri: string,
    movedAt: string,
    cooldownStartedBefore: string,
  ]
>(
  (
    accountId,
    acct,
    targetUri,
    movedAt,
    cooldownStartedBefore,
  ) => sql`INSERT INTO ${t.accountMoves} (account_id, acct, target_uri, moved_at) VALUES (${accountId}, ${acct}, ${targetUri}, ${movedAt})
ON CONFLICT (account_id) DO UPDATE SET
  acct = excluded.acct,
  target_uri = excluded.target_uri,
  moved_at = CASE
    WHEN account_moves.target_uri = excluded.target_uri AND account_moves.cancelled_at IS NULL
    THEN account_moves.moved_at ELSE excluded.moved_at END,
  cancelled_at = NULL
WHERE (account_moves.target_uri = excluded.target_uri AND account_moves.cancelled_at IS NULL)
  OR account_moves.moved_at <= ${cooldownStartedBefore}
RETURNING account_id`,
);

export const findAccountMove = statement<[accountId: string]>((accountId) =>
  qb
    .select({
      acct: t.accountMoves.acct,
      target_uri: t.accountMoves.targetUri,
      moved_at: t.accountMoves.movedAt,
      cancelled_at: t.accountMoves.cancelledAt,
    })
    .from(t.accountMoves)
    .where(eq(t.accountMoves.accountId, accountId)),
);

export const listAccountMovesByIdsJson = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({ account_id: t.accountMoves.accountId, target_uri: t.accountMoves.targetUri })
    .from(t.accountMoves)
    .where(and(isNull(t.accountMoves.cancelledAt), inJsonList(t.accountMoves.accountId, idsJson))),
);
