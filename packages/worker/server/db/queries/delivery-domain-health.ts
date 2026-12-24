import { asc, desc, eq } from "drizzle-orm";
import { literal, qb } from "../builder";
import * as t from "../schema";

export const deleteDeliveryDomainHealth = (domain: string) =>
  qb.delete(t.deliveryDomainHealth).where(eq(t.deliveryDomainHealth.domain, domain));

export const findDeliveryDomainHealth = (domain: string) =>
  qb
    .select({
      domain: t.deliveryDomainHealth.domain,
      kind: t.deliveryDomainHealth.kind,
      failure_days: t.deliveryDomainHealth.failureDays,
      last_failure_day: t.deliveryDomainHealth.lastFailureDay,
      unavailable_since: t.deliveryDomainHealth.unavailableSince,
    })
    .from(t.deliveryDomainHealth)
    .where(eq(t.deliveryDomainHealth.domain, domain));

export const listDeliveryDomainHealth = (limit: number) =>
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
    .limit(limit);

export const listUnavailableDeliveryDomains = () =>
  qb
    .select({ domain: t.deliveryDomainHealth.domain })
    .from(t.deliveryDomainHealth)
    .where(eq(t.deliveryDomainHealth.kind, literal("Unavailable")));

export const upsertDeliveryDomainHealth = (
  domain: string,
  kind: string,
  failureDays: number,
  lastFailureDay: string,
  unavailableSince: string | null,
  updatedAt: string,
) =>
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
        kind: kind,
        failureDays: failureDays,
        lastFailureDay: lastFailureDay,
        unavailableSince: unavailableSince,
        updatedAt: updatedAt,
      },
    });
