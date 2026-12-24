import { type ApiPreviewCardJSON, isPreviewCardType, type PreviewCardType } from "@tstodon/api";
import type { CoveredHosts, InstanceIdentity } from "@tstodon/domain";
import type { Result } from "neverthrow";
import { z } from "zod";
import { afterResponse } from "./after-response";
import { nowIso } from "./clock";
import { jsonStringArray, runD1, type RepositoryError } from "./d1";
import { checkFederatedHost } from "./federated-fetch";
import { decodeHtmlEntities, htmlToText } from "./html";
import { httpUrl, sanitizeRemoteHtml } from "./sanitize-html";
import type { OutboxJob } from "@tstodon/domain";
import {
  findLinkCard as findLinkCardSql,
  listLinkCards as listLinkCardsSql,
  listStaleLinkCards as listStaleLinkCardsSql,
  upsertLinkCard as upsertLinkCardSql,
} from "./db/queries/link-cards";
import { suspendedDomains } from "./admin-domain-block-store";
import { federationAllowHosts, parseInstanceIdentity } from "./runtime-config";
import { setRemoteStatusCard } from "./status-card-store";
import { setStatusCard } from "./status-card-store";
import { queryTyped, runTyped } from "./typed-sql";
import { parseJsonColumn } from "./json-column";
import { runOrQueue } from "./inline-job";

const CardJsonFetchedAtRow = z.object({ card_json: z.string(), fetched_at: z.string() });
const UrlRow = z.object({ url: z.string() });
const UrlCardJsonRow = z.object({ url: z.string(), card_json: z.string() });

/** A small `PreviewCard`: what a client needs to render a link preview. */
export type LinkCard = Readonly<{
  url: string;
  title: string;
  description: string;
  providerName: string;
  providerUrl: string;
  authorName: string;
  authorUrl: string;
  image: string | null;
  type: PreviewCardType;
}>;

const MAX_HTML_CHARS = 200_000;
const FETCH_TIMEOUT_MS = 3000;
/** Previews older than this are refreshed the next time the link is posted. */
const CARD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** How many stale previews one cron run refreshes. */
const STALE_REFRESH_BATCH = 20;

const CardSchema = z.object({
  url: z.string().min(1),
  title: z.string(),
  description: z.string(),
  provider_name: z.string(),
  provider_url: z.string(),
  author_name: z.string(),
  author_url: z.string(),
  image: z.string().nullable(),
  type: z.string().min(1),
});

export const cardDocument = (card: LinkCard): ApiPreviewCardJSON => ({
  url: card.url,
  title: card.title,
  description: card.description,
  // The page's language is not read.
  language: null,
  type: card.type,
  author_name: card.authorName,
  author_url: card.authorUrl,
  provider_name: card.providerName,
  provider_url: card.providerUrl,
  html: "",
  width: 0,
  height: 0,
  image: card.image,
  image_description: "",
  embed_url: "",
  blurhash: null,
  published_at: null,
  // Mastodon 4.3's fediverse author attribution (`fediverse:creator`) is not read.
  authors: [],
});

export const parseCardJson = (raw: string): LinkCard | undefined => {
  const parsed = parseJsonColumn(CardSchema, raw);
  if (parsed.isErr()) {
    return undefined;
  }
  const value = parsed.value;
  return {
    url: value.url,
    title: value.title,
    description: value.description,
    providerName: value.provider_name,
    providerUrl: value.provider_url,
    authorName: value.author_name,
    authorUrl: value.author_url,
    image: value.image,
    // A card cached before its type was checked reads as a link.
    type: isPreviewCardType(value.type) ? value.type : "link",
  };
};

/** A link as cards key it: trailing punctuation dropped, then URL-normalized. */
export const normalizeLinkUrl = (raw: string): string | undefined => {
  try {
    return new URL(raw.replace(/[),.;:!?]+$/, "")).toString();
  } catch {
    return undefined;
  }
};

const ANCHOR = /<a\b([^>]*)>/gi;
const attributeOf = (attributes: string, name: string): string =>
  decodeHtmlEntities(new RegExp(`\\s${name}="([^"]*)"`, "i").exec(attributes)?.[1] ?? "");

/**
 * The link a remote status's card is for, from its HTML as received, as
 * Mastodon's `FetchLinkCardService#parse_urls`: the first `<a>` that is no
 * hashtag or mention. The HTML is read as `sanitizeRemoteHtml` writes it, so
 * every attribute is double-quoted and a comment is gone. Mastodon reads a
 * hashtag or mention from `rel="tag"` and the `u-url` and `h-card` classes;
 * the sanitizer rewrites `rel`, so here the `mention` and `hashtag` classes
 * stand for it. The link of a quote post's `quote-inline` paragraph is the
 * quoted post's, not a card's. Past what Mastodon reads, a URL in the text
 * that is not a link is read when no link is, as before links were read.
 */
export const remoteCardUrl = (html: string): string | undefined => {
  const body = sanitizeRemoteHtml(html).replace(/<p class="quote-inline">[\s\S]*?<\/p>/g, "");
  for (const match of body.matchAll(ANCHOR)) {
    const attributes = match[1] ?? "";
    const skipped = /(?:^|\s)(?:u-url|h-card|mention|hashtag)(?:\s|$)/.test(
      attributeOf(attributes, "class"),
    );
    const url = skipped ? undefined : httpUrl(attributeOf(attributes, "href"));
    if (url !== undefined) {
      return new URL(url).toString();
    }
  }
  return extractFirstUrl(htmlToText(body.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, " ")));
};

/** The first http(s) link in the text, without trailing punctuation. */
export const extractFirstUrl = (text: string): string | undefined => {
  for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/g)) {
    const url = normalizeLinkUrl(match[0]);
    if (url) {
      return url;
    }
  }
  return undefined;
};

const metaContent = (html: string, property: string): string | undefined => {
  const pattern = new RegExp(`<meta[^>]+(?:property|name)=["']${property}["'][^>]*>`, "i");
  const tag = pattern.exec(html)?.[0];
  if (!tag) {
    return undefined;
  }
  const content = /content=["']([^"']*)["']/i.exec(tag)?.[1];
  return content && content.trim().length > 0 ? decodeHtmlEntities(content.trim()) : undefined;
};

const absolute = (value: string | undefined, base: string): string | null => {
  if (value === undefined) {
    return null;
  }
  try {
    return new URL(value, base).toString();
  } catch {
    return null;
  }
};

/** Open Graph / `<title>` fields; only what a preview needs. */
export const parseLinkCard = (html: string, url: string): LinkCard => {
  const document = html.slice(0, MAX_HTML_CHARS);
  const parsed = new URL(url);
  const title =
    metaContent(document, "og:title") ??
    decodeHtmlEntities(/<title[^>]*>([^<]*)<\/title>/i.exec(document)?.[1]?.trim() ?? "");
  const description =
    metaContent(document, "og:description") ?? metaContent(document, "description") ?? "";
  const siteName = metaContent(document, "og:site_name") ?? parsed.hostname;
  return {
    url,
    title,
    description,
    providerName: siteName,
    providerUrl: `${parsed.protocol}//${parsed.hostname}`,
    authorName: metaContent(document, "article:author") ?? "",
    authorUrl: absolute(metaContent(document, "article:author"), url) ?? "",
    image: absolute(metaContent(document, "og:image"), url),
    type: "link",
  };
};

const cachedCard = async (
  db: D1Database,
  url: string,
): Promise<Result<Readonly<{ card: LinkCard; fresh: boolean }> | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, findLinkCardSql(url), CardJsonFetchedAtRow);
    const row = rows[0];
    if (row === undefined) {
      return undefined;
    }
    const card = parseCardJson(row.card_json);
    if (!card) {
      return undefined;
    }
    const fetched = Date.parse(row.fetched_at);
    return { card, fresh: Number.isFinite(fetched) && Date.now() - fetched < CARD_TTL_MS };
  });

/** How a page fetch is bounded: the redirects it follows, its deadline, and what it accepts. */
export type PageFetchLimits = Readonly<{ redirects: number; timeoutMs: number; accept: string }>;

/** A preview fetch follows five redirects within 3 s. */
const PREVIEW_FETCH: PageFetchLimits = {
  redirects: 5,
  timeoutMs: FETCH_TIMEOUT_MS,
  accept: "text/html,application/xhtml+xml",
};

type GuardedFetch =
  | Readonly<{ kind: "Response"; response: Response }>
  | Readonly<{ kind: "Refused" }>
  | Readonly<{ kind: "Unavailable" }>;

/**
 * GETs the page, following redirects by hand so every hop's host passes the
 * federation rules and the DNS check, not only the first. A redirect past the
 * hop limit, or to a non-http(s) or malformed target, is refused.
 */
export const fetchGuarded = async (
  first: URL,
  identity: InstanceIdentity,
  options: Readonly<{
    allowHosts?: ReadonlySet<string>;
    blockedHosts?: CoveredHosts;
  }>,
  limits: PageFetchLimits = PREVIEW_FETCH,
): Promise<GuardedFetch> => {
  const signal = AbortSignal.timeout(limits.timeoutMs);
  let url = first;
  for (let hops = 0; hops <= limits.redirects; hops += 1) {
    const admitted = await checkFederatedHost(url.hostname, identity.domain, options);
    if (admitted !== "Admitted") {
      return { kind: admitted === "Refused" ? "Refused" : "Unavailable" };
    }
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: limits.accept,
        "User-Agent": `tstodon (${identity.publicOrigin})`,
      },
      redirect: "manual",
      signal,
    });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || location === null) {
      return { kind: "Response", response };
    }
    await response.body?.cancel();
    const next = absolute(location, url.href);
    if (next === null || !/^https?:/.test(next)) {
      return { kind: "Refused" };
    }
    url = new URL(next);
  }
  return { kind: "Refused" };
};

/**
 * Unfurl outcome: `Transient` is worth retrying, everything else is settled.
 */
export type LinkCardOutcome =
  | Readonly<{ kind: "Built"; card: LinkCard }>
  | Readonly<{ kind: "Cached"; card: LinkCard }>
  /** A refresh failed and the aged preview stands in; it must not replace a newer card. */
  | Readonly<{ kind: "Stale"; card: LinkCard }>
  | Readonly<{ kind: "Skipped" }>
  | Readonly<{ kind: "Transient" }>;

/**
 * Preview card for a link, from the cache when possible. Fetching is bounded
 * (3 s, 200 kB) and refused for hosts the federation rules already reject, so a
 * slow or hostile host cannot make a request fail or reach into the network.
 * Called after the response or from the queue, never on a request path.
 */
export const resolveLinkCard = async (
  env: Env,
  identity: InstanceIdentity,
  url: string,
  options: Readonly<{
    allowHosts?: ReadonlySet<string>;
    blockedHosts?: CoveredHosts;
  }> = {},
): Promise<LinkCardOutcome> => {
  const cached = await cachedCard(env.DB, url);
  if (cached.isErr()) {
    return { kind: "Transient" };
  }
  if (cached.value?.fresh) {
    return { kind: "Cached", card: cached.value.card };
  }
  // A stale preview is refreshed below; if the refresh fails we keep serving it.
  const stale = cached.value?.card;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { kind: "Skipped" };
  }
  let response: Response;
  try {
    const followed = await fetchGuarded(parsed, identity, options);
    if (followed.kind !== "Response") {
      return followed.kind === "Refused" ? { kind: "Skipped" } : { kind: "Transient" };
    }
    response = followed.response;
  } catch {
    // Timeouts and network errors are worth another attempt.
    return stale ? { kind: "Stale", card: stale } : { kind: "Transient" };
  }
  if (response.status >= 500) {
    return stale ? { kind: "Stale", card: stale } : { kind: "Transient" };
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.ok || !contentType.includes("html")) {
    return stale ? { kind: "Stale", card: stale } : { kind: "Skipped" };
  }
  let html: string;
  try {
    html = (await response.text()).slice(0, MAX_HTML_CHARS);
  } catch {
    return stale ? { kind: "Stale", card: stale } : { kind: "Transient" };
  }
  const card = parseLinkCard(html, url);
  // The card is cached so the same link is never unfurled twice.
  const stored = await cacheLinkCard(env.DB, url, card);
  if (stored.isErr()) {
    return stale ? { kind: "Stale", card: stale } : { kind: "Transient" };
  }
  return { kind: "Built", card };
};

/** Convenience wrapper: the card, or `undefined` when there is none. */
export const buildLinkCard = async (
  env: Env,
  identity: InstanceIdentity,
  url: string,
  options: Readonly<{
    allowHosts?: ReadonlySet<string>;
    blockedHosts?: CoveredHosts;
  }> = {},
): Promise<LinkCard | undefined> => {
  const outcome = await resolveLinkCard(env, identity, url, options);
  return outcome.kind === "Built" || outcome.kind === "Cached" || outcome.kind === "Stale"
    ? outcome.card
    : undefined;
};

/** URLs whose cached preview has aged out, oldest first. */
export const listStaleLinkCardUrls = async (
  db: D1Database,
  limit: number,
): Promise<ReadonlyArray<string>> => {
  const before = new Date(Date.now() - CARD_TTL_MS).toISOString();
  const queried = await runD1(async () =>
    queryTyped(db, listStaleLinkCardsSql(before, limit), UrlRow),
  );
  return queried.isOk() ? queried.value.map((row) => row.url) : [];
};

/** Store a card in the URL cache (what the unfurl writes). */
export const cacheLinkCard = async (
  db: D1Database,
  url: string,
  card: LinkCard,
): Promise<Result<void, RepositoryError>> => {
  const written = await runD1(async () => {
    await runTyped(db, upsertLinkCardSql(url, JSON.stringify(cardDocument(card)), nowIso()));
  });
  return written.map(() => undefined);
};

/** Cached cards for the given URLs, keyed by URL. */
export const listCachedLinkCards = async (
  db: D1Database,
  urls: ReadonlyArray<string>,
): Promise<ReadonlyMap<string, LinkCard>> => {
  const unique = [...new Set(urls.filter((url) => url.length > 0))];
  if (unique.length === 0) {
    return new Map<string, LinkCard>();
  }
  const queried = await runD1(async () =>
    queryTyped(db, listLinkCardsSql(jsonStringArray(unique)), UrlCardJsonRow),
  );
  if (queried.isErr()) {
    return new Map<string, LinkCard>();
  }
  return new Map(
    queried.value.flatMap((row): [string, LinkCard][] => {
      const card = parseCardJson(row.card_json);
      return card ? [[row.url, card]] : [];
    }),
  );
};

/**
 * Cron path: refresh the oldest stale previews, a bounded batch per run.
 * Failures leave the existing (stale) card in place.
 */
export const refreshStaleLinkCards = async (env: Env): Promise<void> => {
  const identity = parseInstanceIdentity(env);
  if (identity.isErr()) {
    return;
  }
  const urls = await listStaleLinkCardUrls(env.DB, STALE_REFRESH_BATCH);
  if (urls.length === 0) {
    return;
  }
  const options = {
    allowHosts: await federationAllowHosts(env),
    blockedHosts: await suspendedDomains(env.DB),
  };
  for (const url of urls) {
    await resolveLinkCard(env, identity.value, url, options);
  }
};

/**
 * Unfurl `url`, the link a stored status (or remote status) has a card for,
 * once the response is ready, never on the request path; the queue retries
 * it only after a transient failure. No `url`, no card.
 */
export const startLinkCard = (
  env: Env,
  target: "Status" | "RemoteStatus",
  id: string,
  url: string | undefined,
): void => {
  if (!url) {
    return;
  }
  const job = { kind: "ProcessLinkCard", target, id, url } as const satisfies OutboxJob;
  afterResponse(job.kind, () => runOrQueue(env, job, processLinkCardJob));
};

/**
 * Unfurl and store the card for one status. Returns `"retry"` for transient
 * failures (timeouts, 5xx, storage errors) so the queue can try again; a
 * refused or non-HTML link is settled and never retried.
 */
export const processLinkCardJob = async (
  env: Env,
  job: Extract<OutboxJob, { kind: "ProcessLinkCard" }>,
): Promise<"ok" | "retry"> => {
  const identity = parseInstanceIdentity(env);
  if (identity.isErr()) {
    return "retry";
  }
  const outcome = await resolveLinkCard(env, identity.value, job.url, {
    allowHosts: await federationAllowHosts(env),
    blockedHosts: await suspendedDomains(env.DB),
  });
  if (outcome.kind === "Transient") {
    return "retry";
  }
  if (outcome.kind === "Skipped") {
    return "ok";
  }
  const cardJson = JSON.stringify(cardDocument(outcome.card));
  // A stand-in from a failed refresh can finish after a successful one for
  // the same status; it only fills a status that has no card for this link.
  const write = outcome.kind === "Stale" ? "IfMissing" : "Always";
  const stored =
    job.target === "Status"
      ? await setStatusCard(env.DB, job.id, cardJson, job.url, write)
      : await setRemoteStatusCard(env.DB, job.id, cardJson, job.url, write);
  return stored.isErr() ? "retry" : "ok";
};
