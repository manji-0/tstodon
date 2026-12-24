import { eq } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

/**
 * An admin's lifts of the actor's domain block limits go with it, as the
 * limitation they lift (`purgeRemoteActorDomainLimits`).
 */
export const purgeRemoteActorDomainLifts = statement<[actorUri: string]>((actorUri) =>
  qb.delete(t.remoteActorDomainLifts).where(eq(t.remoteActorDomainLifts.actorUri, actorUri)),
);
