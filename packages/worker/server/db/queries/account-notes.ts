import { and, eq, or, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const deleteAccountNote = statement<[accountId: string, target: string]>(
  (accountId, target) =>
    qb
      .delete(t.accountNotes)
      .where(
        and(
          eq(t.accountNotes.accountId, accountId),
          or(eq(t.accountNotes.targetAccountId, target), eq(t.accountNotes.targetActorUri, target)),
        ),
      )
      .returning({ target_actor_uri: t.accountNotes.targetActorUri }),
);

/**
 * One equality branch per target column, so each uses an index instead of an
 * OR that reads every note of the account.
 */
export const findAccountNote = statement<[accountId: string, target: string]>(
  (accountId, target) => sql`SELECT note FROM ${t.accountNotes}
WHERE account_id = ${accountId} AND target_actor_uri = ${target}
UNION ALL
SELECT note FROM ${t.accountNotes}
WHERE account_id = ${accountId} AND target_account_id = ${target}
LIMIT 1`,
);

export const findAccountNotesOfTargetsJson = statement<[accountId: string, targetsJson: string]>(
  (accountId, targetsJson) =>
    qb
      .select({
        target_account_id: t.accountNotes.targetAccountId,
        target_actor_uri: t.accountNotes.targetActorUri,
        note: t.accountNotes.note,
      })
      .from(t.accountNotes)
      .where(
        and(
          eq(t.accountNotes.accountId, accountId),
          or(
            inJsonList(t.accountNotes.targetAccountId, targetsJson),
            inJsonList(t.accountNotes.targetActorUri, targetsJson),
          ),
        ),
      ),
);

/**
 * Each noter's own note on `movedToTarget` too, as findAccountNote reads it.
 */
export const listNotersOfActor = statement<
  [targetActorUri: string, afterAccountId: string, limit: number, movedToTarget: string]
>(
  (targetActorUri, afterAccountId, limit, movedToTarget) => sql`SELECT n.account_id, n.note,
  (SELECT t.note FROM ${t.accountNotes} t
   WHERE t.account_id = n.account_id
     AND (t.target_account_id = ${movedToTarget} OR t.target_actor_uri = ${movedToTarget})
   LIMIT 1) AS moved_to_note
FROM ${t.accountNotes} n
WHERE n.target_actor_uri = ${targetActorUri} AND n.account_id > ${afterAccountId} ORDER BY n.account_id LIMIT ${limit}`,
);

export const purgeRemoteActorNotes = statement<[actorUri: string]>((actorUri) =>
  qb.delete(t.accountNotes).where(eq(t.accountNotes.targetActorUri, actorUri)),
);

export const upsertAccountNote = statement<
  [
    accountId: string,
    targetAccountId: string | null,
    targetActorUri: string,
    note: string,
    now: string,
  ]
>((accountId, targetAccountId, targetActorUri, note, now) =>
  qb
    .insert(t.accountNotes)
    .values({
      accountId: accountId,
      targetAccountId: targetAccountId,
      targetActorUri: targetActorUri,
      note: note,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [t.accountNotes.accountId, t.accountNotes.targetActorUri],
      set: { targetAccountId: sql`${targetAccountId}`, note: sql`${note}`, updatedAt: sql`${now}` },
    }),
);
