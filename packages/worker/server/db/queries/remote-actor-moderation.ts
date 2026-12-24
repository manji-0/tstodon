import { eq, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const deleteRemoteActorModeration = statement<[actorUri: string]>((actorUri) =>
  qb
    .delete(t.remoteActorModeration)
    .where(eq(t.remoteActorModeration.actorUri, actorUri))
    .returning({ actor_uri: t.remoteActorModeration.actorUri }),
);

export const findRemoteActorModeration = statement<[actorUri: string]>((actorUri) =>
  qb
    .select({
      moderation: t.remoteActorModeration.moderation,
      sensitized: t.remoteActorModeration.sensitized,
    })
    .from(t.remoteActorModeration)
    .where(eq(t.remoteActorModeration.actorUri, actorUri))
    .limit(1),
);

export const listRemoteActorModerations = statement<[actorUrisJson: string]>((actorUrisJson) =>
  qb
    .select({
      actor_uri: t.remoteActorModeration.actorUri,
      moderation: t.remoteActorModeration.moderation,
      sensitized: t.remoteActorModeration.sensitized,
    })
    .from(t.remoteActorModeration)
    .where(inJsonList(t.remoteActorModeration.actorUri, actorUrisJson)),
);

export const upsertRemoteActorModeration = statement<
  [actorUri: string, moderation: string | null, sensitized: number, now: string]
>((actorUri, moderation, sensitized, now) =>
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
      set: {
        moderation: sql`${moderation}`,
        sensitized: sql`${sensitized}`,
        updatedAt: sql`${now}`,
      },
    }),
);
