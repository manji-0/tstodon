import { asc, eq, lte } from "drizzle-orm";
import { inJsonList, qb } from "../builder";
import * as t from "../schema";

export const findLinkCard = (url: string) =>
  qb
    .select({ card_json: t.linkCards.cardJson, fetched_at: t.linkCards.fetchedAt })
    .from(t.linkCards)
    .where(eq(t.linkCards.url, url));

export const listLinkCards = (urlsJson: string) =>
  qb
    .select({ url: t.linkCards.url, card_json: t.linkCards.cardJson })
    .from(t.linkCards)
    .where(inJsonList(t.linkCards.url, urlsJson));

export const listStaleLinkCards = (before: string, limit: number) =>
  qb
    .select({ url: t.linkCards.url })
    .from(t.linkCards)
    .where(lte(t.linkCards.fetchedAt, before))
    .orderBy(asc(t.linkCards.fetchedAt))
    .limit(limit);

export const upsertLinkCard = (url: string, cardJson: string, now: string) =>
  qb
    .insert(t.linkCards)
    .values({ url: url, cardJson: cardJson, fetchedAt: now })
    .onConflictDoUpdate({ target: t.linkCards.url, set: { cardJson: cardJson, fetchedAt: now } });
