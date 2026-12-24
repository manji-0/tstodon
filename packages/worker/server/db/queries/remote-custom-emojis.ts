import { sql } from "drizzle-orm";
import { statement } from "../builder";
import * as t from "../schema";

/**
 * The enabled emoji of each `[domain, shortcode]` of `pairsJson`, one seek of
 * the primary key each, as Mastodon's `EntityCache#emoji` reads
 * `CustomEmoji.enabled.where(shortcode:, domain:)`.
 */
export const findRemoteCustomEmojis = statement<[pairsJson: string]>(
  (pairsJson) => sql`SELECT r.domain, r.shortcode, r.image_url
FROM json_each(${pairsJson}) w
JOIN ${t.remoteCustomEmojis} r
  ON r.domain = json_extract(w.value, '$[0]') AND r.shortcode = json_extract(w.value, '$[1]')
WHERE r.disabled = 0`,
);
