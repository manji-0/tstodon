import { eq } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

/**
 * A domain block's limitation of the actor goes with it, as Mastodon destroys the
 * account that carried `silenced_at` / `suspended_at`; an actor fetched again is a new account.
 */
export const purgeRemoteActorDomainLimits = statement<[actorUri: string]>((actorUri) =>
  qb.delete(t.remoteActorDomainLimits).where(eq(t.remoteActorDomainLimits.actorUri, actorUri)),
);
