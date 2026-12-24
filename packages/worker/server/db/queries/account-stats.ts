import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const accountStatsByIdsJson = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({
      account_id: t.accountStats.accountId,
      statuses_count: t.accountStats.statusesCount,
      followers_count: t.accountStats.followersCount,
      following_count: t.accountStats.followingCount,
    })
    .from(t.accountStats)
    .where(inJsonList(t.accountStats.accountId, idsJson)),
);
