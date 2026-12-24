import { qb, statement } from "../builder";
import * as t from "../schema";

export const insertOutboundDepartedSigner = statement<
  [activityId: string, username: string, privateKeyJwk: string]
>((activityId, username, privateKeyJwk) =>
  qb
    .insert(t.outboundDepartedSigners)
    .values({ activityId: activityId, username: username, privateKeyJwk: privateKeyJwk }),
);
