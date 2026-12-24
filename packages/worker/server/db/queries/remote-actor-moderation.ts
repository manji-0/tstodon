import { eq } from "drizzle-orm";
import { inJsonList, qb } from "../builder";
import * as t from "../schema";

export const deleteRemoteActorModeration = (actorUri: string) =>
  qb
    .delete(t.remoteActorModeration)
    .where(eq(t.remoteActorModeration.actorUri, actorUri))
    .returning({ actor_uri: t.remoteActorModeration.actorUri });

export const findRemoteActorModeration = (actorUri: string) =>
  qb
    .select({
      moderation: t.remoteActorModeration.moderation,
      sensitized: t.remoteActorModeration.sensitized,
    })
    .from(t.remoteActorModeration)
    .where(eq(t.remoteActorModeration.actorUri, actorUri))
    .limit(1);

export const listRemoteActorModerations = (actorUrisJson: string) =>
  qb
    .select({
      actor_uri: t.remoteActorModeration.actorUri,
      moderation: t.remoteActorModeration.moderation,
      sensitized: t.remoteActorModeration.sensitized,
    })
    .from(t.remoteActorModeration)
    .where(inJsonList(t.remoteActorModeration.actorUri, actorUrisJson));

export const upsertRemoteActorModeration = (
  actorUri: string,
  moderation: string | null,
  sensitized: number,
  now: string,
) =>
  qb
    .insert(t.remoteActorModeration)
    .values({
      actorUri: actorUri,
      moderation: moderation,
      sensitized: sensitized,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: t.remoteActorModeration.actorUri,
      set: { moderation: moderation, sensitized: sensitized, updatedAt: now },
    });
