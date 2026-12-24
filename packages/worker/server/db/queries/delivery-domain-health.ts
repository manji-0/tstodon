import { asc, desc, eq, sql } from "drizzle-orm";
import { literal, qb, statement } from "../builder";
import * as t from "../schema";

export const deleteDeliveryDomainHealth = statement<[domain: string]>((domain) =>
  qb.delete(t.deliveryDomainHealth).where(eq(t.deliveryDomainHealth.domain, domain)),
);

export const findDeliveryDomainHealth = statement<[domain: string]>((domain) =>
  qb
    .select({
      domain: t.deliveryDomainHealth.domain,
      kind: t.deliveryDomainHealth.kind,
      failure_days: t.deliveryDomainHealth.failureDays,
      last_failure_day: t.deliveryDomainHealth.lastFailureDay,
      unavailable_since: t.deliveryDomainHealth.unavailableSince,
    })
    .from(t.deliveryDomainHealth)
    .where(eq(t.deliveryDomainHealth.domain, domain)),
);

export const listDeliveryDomainHealth = statement<[limit: number]>((limit) =>
  qb
    .select({
      domain: t.deliveryDomainHealth.domain,
      kind: t.deliveryDomainHealth.kind,
      failure_days: t.deliveryDomainHealth.failureDays,
      last_failure_day: t.deliveryDomainHealth.lastFailureDay,
      unavailable_since: t.deliveryDomainHealth.unavailableSince,
    })
    .from(t.deliveryDomainHealth)
    .orderBy(desc(t.deliveryDomainHealth.kind), asc(t.deliveryDomainHealth.domain))
    .limit(limit),
);

export const listUnavailableDeliveryDomains = statement<[]>(() =>
  qb
    .select({ domain: t.deliveryDomainHealth.domain })
    .from(t.deliveryDomainHealth)
    .where(eq(t.deliveryDomainHealth.kind, literal("Unavailable"))),
);

export const upsertDeliveryDomainHealth = statement<
  [
    domain: string,
    kind: string,
    failureDays: number,
    lastFailureDay: string,
    unavailableSince: string | null,
    updatedAt: string,
  ]
>((domain, kind, failureDays, lastFailureDay, unavailableSince, updatedAt) =>
  qb
    .insert(t.deliveryDomainHealth)
    .values({
      domain: domain,
      kind: kind,
      failureDays: failureDays,
      lastFailureDay: lastFailureDay,
      unavailableSince: unavailableSince,
      updatedAt: updatedAt,
    })
    .onConflictDoUpdate({
      target: t.deliveryDomainHealth.domain,
      set: {
        kind: sql`${kind}`,
        failureDays: sql`${failureDays}`,
        lastFailureDay: sql`${lastFailureDay}`,
        unavailableSince: sql`${unavailableSince}`,
        updatedAt: sql`${updatedAt}`,
      },
    }),
);
