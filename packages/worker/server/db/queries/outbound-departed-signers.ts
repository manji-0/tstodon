import { qb } from "../builder";
import * as t from "../schema";

export const insertOutboundDepartedSigner = (
  activityId: string,
  username: string,
  privateKeyJwk: string,
) =>
  qb
    .insert(t.outboundDepartedSigners)
    .values({ activityId: activityId, username: username, privateKeyJwk: privateKeyJwk });
