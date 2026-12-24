import { asc, eq, lte, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const findLinkCard = statement<[url: string]>((url) =>
  qb
    .select({ card_json: t.linkCards.cardJson, fetched_at: t.linkCards.fetchedAt })
    .from(t.linkCards)
    .where(eq(t.linkCards.url, url)),
);

export const listLinkCards = statement<[urlsJson: string]>((urlsJson) =>
  qb
    .select({ url: t.linkCards.url, card_json: t.linkCards.cardJson })
    .from(t.linkCards)
    .where(inJsonList(t.linkCards.url, urlsJson)),
);

export const listStaleLinkCards = statement<[before: string, limit: number]>((before, limit) =>
  qb
    .select({ url: t.linkCards.url })
    .from(t.linkCards)
    .where(lte(t.linkCards.fetchedAt, before))
    .orderBy(asc(t.linkCards.fetchedAt))
    .limit(limit),
);

export const upsertLinkCard = statement<[url: string, cardJson: string, now: string]>(
  (url, cardJson, now) =>
    qb
      .insert(t.linkCards)
      .values({ url: url, cardJson: cardJson, fetchedAt: now })
      .onConflictDoUpdate({
        target: t.linkCards.url,
        set: { cardJson: sql`${cardJson}`, fetchedAt: sql`${now}` },
      }),
);
