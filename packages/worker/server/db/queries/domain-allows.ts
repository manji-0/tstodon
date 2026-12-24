import { qb } from "../builder";
import * as t from "../schema";

export const listAllowedDomains = () =>
  qb.select({ domain: t.domainAllows.domain }).from(t.domainAllows);
