import { and, eq, or, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const deleteEndorsement = statement<[accountId: string, target: string]>(
  (accountId, target) =>
    qb
      .delete(t.endorsements)
      .where(
        and(
          eq(t.endorsements.accountId, accountId),
          or(eq(t.endorsements.targetAccountId, target), eq(t.endorsements.targetActorUri, target)),
        ),
      )
      .returning({ target_actor_uri: t.endorsements.targetActorUri }),
);

export const findEndorsementsOfTargetsJson = statement<[accountId: string, targetsJson: string]>(
  (accountId, targetsJson) =>
    qb
      .select({
        target_account_id: t.endorsements.targetAccountId,
        target_actor_uri: t.endorsements.targetActorUri,
      })
      .from(t.endorsements)
      .where(
        and(
          eq(t.endorsements.accountId, accountId),
          or(
            inJsonList(t.endorsements.targetAccountId, targetsJson),
            inJsonList(t.endorsements.targetActorUri, targetsJson),
          ),
        ),
      ),
);

export const insertEndorsement = statement<
  [
    id: string,
    accountId: string,
    targetAccountId: string | null,
    targetActorUri: string,
    createdAt: string,
  ]
>((id, accountId, targetAccountId, targetActorUri, createdAt) =>
  qb
    .insert(t.endorsements)
    .values({
      id: id,
      accountId: accountId,
      targetAccountId: targetAccountId,
      targetActorUri: targetActorUri,
      createdAt: createdAt,
    })
    .onConflictDoUpdate({
      target: [t.endorsements.accountId, t.endorsements.targetActorUri],
      set: { targetAccountId: sql`${targetAccountId}` },
    }),
);

export const purgeRemoteActorEndorsements = statement<[actorUri: string]>((actorUri) =>
  qb.delete(t.endorsements).where(eq(t.endorsements.targetActorUri, actorUri)),
);
