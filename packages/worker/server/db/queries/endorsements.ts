import { and, eq, or } from "drizzle-orm";
import { inJsonList, qb } from "../builder";
import * as t from "../schema";

export const deleteEndorsement = (accountId: string, target: string) =>
  qb
    .delete(t.endorsements)
    .where(
      and(
        eq(t.endorsements.accountId, accountId),
        or(eq(t.endorsements.targetAccountId, target), eq(t.endorsements.targetActorUri, target)),
      ),
    )
    .returning({ target_actor_uri: t.endorsements.targetActorUri });

export const findEndorsementsOfTargetsJson = (accountId: string, targetsJson: string) =>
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
    );

export const insertEndorsement = (
  id: string,
  accountId: string,
  targetAccountId: string | null,
  targetActorUri: string,
  createdAt: string,
) =>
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
      set: { targetAccountId: targetAccountId },
    });

export const purgeRemoteActorEndorsements = (actorUri: string) =>
  qb.delete(t.endorsements).where(eq(t.endorsements.targetActorUri, actorUri));
