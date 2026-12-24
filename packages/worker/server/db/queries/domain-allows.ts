import { qb, statement } from "../builder";
import * as t from "../schema";

export const listAllowedDomains = statement<[]>(() =>
  qb.select({ domain: t.domainAllows.domain }).from(t.domainAllows),
);
