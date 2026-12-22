import { env } from "cloudflare:test";
import { Hostname } from "@tstodon/domain";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { domainRestrictedActorSql } from "./domain-hidden-actors";
import {
  clearRemoteMediaForDomain,
  listKnownRemoteInboxes,
  listOtherNoteReplies,
  searchRemoteActors,
} from "./generated/prisma/sql";
import { hostKeyRange } from "./host-key";
import { d1PrepareTyped, type TypedSqlLike } from "./typed-sql";

const plan = async (typed: TypedSqlLike): Promise<string[]> => {
  const { results } = await d1PrepareTyped(env.DB, {
    sql: `EXPLAIN QUERY PLAN ${typed.sql}`,
    values: typed.values,
  }).all();
  return z
    .array(z.object({ detail: z.string() }))
    .parse(results)
    .map((row) => row.detail);
};

const range = hostKeyRange(Hostname.ofAuthority("example.com"));

/**
 * A domain rule covers its subdomains by host key (`host_keys`). A statement
 * that asks about the actors of its rows reads each one's rules through
 * `remote_actor_rules`; one that walks every actor reads
 * `remote_actor_domain_rules`, which lists each rule's actors once.
 */
describe("statements that apply instance domain rules", () => {
  it.each([
    [
      "a timeline",
      {
        sql: `SELECT s.id FROM remote_statuses s WHERE NOT ${domainRestrictedActorSql("s.actor_uri").replace("?", "$1")} ORDER BY s.id DESC LIMIT 20`,
        values: [""],
      },
    ],
    ["a note's replies", listOtherNoteReplies("1", "2", "https://example.com/notes/1", "", 20)],
    ["account search", searchRemoteActors("bob", "[]", 20, 0)],
  ])("seeks the rules over each row's actor in %s", async (_, typed) => {
    const details = await plan(typed);

    // `SCAN domain_blocks` is `EXISTS (SELECT 1 FROM domain_blocks)`, which stops at one row.
    expect(details.filter((detail) => /^SCAN (r|d|n|l)\b/.test(detail))).toEqual([]);
    expect(details).toContainEqual(
      expect.stringMatching(/^SEARCH r USING INDEX \S+ \(actor_uri=\?\)/),
    );
    expect(details).toContainEqual(
      expect.stringMatching(/^SEARCH d USING INDEX idx_domain_blocks_domain_key \(domain_key=\?\)/),
    );
  });

  it("reads no more for a timeline when the instance blocks more domains", async () => {
    const rowsRead = async (): Promise<number> => {
      const { meta } = await env.DB.prepare(
        `SELECT a.actor_uri FROM remote_actors a WHERE a.host LIKE 'rows%.rules-plan.example' AND NOT ${domainRestrictedActorSql("a.actor_uri")}`,
      )
        .bind("")
        .all();
      return meta.rows_read;
    };
    const series = "WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < 300)";
    await env.DB.prepare(
      `${series} INSERT INTO remote_actors (actor_uri, username, domain, inbox_uri, fetched_at)
       SELECT 'https://rows' || n || '.rules-plan.example/u', 'u', 'rows' || n || '.rules-plan.example',
         'https://rows' || n || '.rules-plan.example/inbox', '2026-01-01T00:00:00.000Z' FROM s LIMIT 20`,
    ).run();
    // With no block at all the rules are not read, so start from one.
    await env.DB.prepare(
      "INSERT INTO domain_blocks (id, domain, severity) VALUES ('rules-plan-0', 'blocked0.rules-plan.test', 'suspend')",
    ).run();
    const before = await rowsRead();
    await env.DB.prepare(
      `${series} INSERT INTO domain_blocks (id, domain, severity)
       SELECT 'rules-plan-' || n, 'blocked' || n || '.rules-plan.test', 'suspend' FROM s`,
    ).run();

    expect(await rowsRead()).toBe(before);
  });

  it("walks the actors once for the known inboxes, and the rules by host key", async () => {
    const details = await plan(listKnownRemoteInboxes(100));

    expect(details.filter((detail) => /^SCAN (d|n|domain_blocks)\b/.test(detail))).toEqual([]);
    expect(details).toContainEqual(expect.stringMatching(/USING INDEX idx_remote_actors_host_key/));
  });

  it("seeks a domain's actors and its subdomains' by host key range when clearing media", async () => {
    const details = await plan(clearRemoteMediaForDomain(range.from, range.to, "now"));

    expect(details.filter((detail) => /^SCAN remote_actors\b/.test(detail))).toEqual([]);
    expect(details).toContainEqual(
      expect.stringMatching(/idx_remote_actors_host_key \(host_key>\? AND host_key<\?\)/),
    );
    expect(details).toContainEqual(
      expect.stringMatching(
        /idx_remote_actors_uri_host_key \(uri_host_key>\? AND uri_host_key<\?\)/,
      ),
    );
  });
});
