import { eq } from "drizzle-orm";
import { literal, qb, statement } from "../builder";
import * as t from "../schema";

export const findDomainPolicyRevision = statement<[]>(() =>
  qb
    .select({ token: t.domainPolicyRevision.token })
    .from(t.domainPolicyRevision)
    .where(eq(t.domainPolicyRevision.id, literal(1))),
);
