import { qb, statement } from "../builder";
import * as t from "../schema";

/**
 * No row comes back when a report for the same `Flag` was already filed.
 */
export const insertReport = statement<
  [
    id: string,
    accountId: string | null,
    reporterActorUri: string | null,
    targetAccountId: string | null,
    targetActorUri: string | null,
    statusIdsJson: string,
    comment: string,
    category: string,
    ruleIdsJson: string,
    forwarded: number,
    flagUri: string | null,
    createdAt: string,
    reporterAcct: string | null,
    targetAcct: string | null,
  ]
>(
  (
    id,
    accountId,
    reporterActorUri,
    targetAccountId,
    targetActorUri,
    statusIdsJson,
    comment,
    category,
    ruleIdsJson,
    forwarded,
    flagUri,
    createdAt,
    reporterAcct,
    targetAcct,
  ) =>
    qb
      .insert(t.reports)
      .values({
        id: id,
        accountId: accountId,
        reporterActorUri: reporterActorUri,
        targetAccountId: targetAccountId,
        targetActorUri: targetActorUri,
        statusIdsJson: statusIdsJson,
        comment: comment,
        category: category,
        ruleIdsJson: ruleIdsJson,
        forwarded: forwarded,
        flagUri: flagUri,
        createdAt: createdAt,
        reporterAcct: reporterAcct,
        targetAcct: targetAcct,
      })
      .onConflictDoNothing({ target: t.reports.flagUri })
      .returning({ id: t.reports.id }),
);
