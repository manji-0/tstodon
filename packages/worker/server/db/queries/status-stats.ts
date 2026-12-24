import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const statusStatsByIdsJson = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({
      status_id: t.statusStats.statusId,
      favourites_count: t.statusStats.favouritesCount,
      reblogs_count: t.statusStats.reblogsCount,
      quotes_count: t.statusStats.quotesCount,
      replies_count: t.statusStats.repliesCount,
    })
    .from(t.statusStats)
    .where(inJsonList(t.statusStats.statusId, idsJson)),
);
