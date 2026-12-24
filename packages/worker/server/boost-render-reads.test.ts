import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import { ApiStatus } from "@tstodon/api";
import { expectContract } from "../test/api-contract";
import { authHeaders, signedInAccount } from "../test/auth-fixture";
import { meter, patchD1, resetMeter } from "../test/meter";
import { remoteActor } from "../test/remote-actor-fixture";
import { plainSql } from "../test/sql-text";

/**
 * A boost's answer wraps the boosted status, which the request has already
 * read to judge the boost. Reading it again held the answer for one more D1
 * round.
 */

const PUBLIC = "https://www.w3.org/ns/activitystreams#Public";

const call = async (email: string, path: string, body?: unknown) => {
  const response = await SELF.fetch(`https://example.com${path}`, {
    method: path.endsWith("/reblog") || body !== undefined ? "POST" : "GET",
    headers: { "content-type": "application/json", ...(await authHeaders(email)) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  expect(response.status).toBe(200);
  return expectContract(ApiStatus, await response.json());
};

/** Boost the status, and how often that read its row, as a whole status, from `table`. */
const boostReads = async (email: string, statusId: string, table: string) => {
  // Sign in outside the count.
  await authHeaders(email);
  resetMeter();
  const boost = await call(email, `/api/v1/statuses/${statusId}/reblog`);
  const reads = meter.tally.statementRows.filter(({ sql, params }) => {
    const text = plainSql(sql);
    return (
      text.includes(`FROM ${table} WHERE`) &&
      /\bspoiler_text\b/.test(text) &&
      params.some((param) => typeof param === "string" && param.includes(statusId))
    );
  });
  return { boost, reads: reads.filter((read) => read.rowsRead > 0).length };
};

describe("the answer to a boost", () => {
  it("wraps a local status without reading it again", async () => {
    patchD1();
    await signedInAccount("boost-reads-author@example.com");
    const note = await call("boost-reads-author@example.com", "/api/v1/statuses", {
      status: "boost me #once",
    });

    const booster = "boost-reads-local@example.com";
    const first = await boostReads(booster, note.id, "statuses");
    expect(first.reads).toBe(1);
    expect(first.boost.reblog?.id).toBe(note.id);
    expect(first.boost).toEqual(await call(booster, `/api/v1/statuses/${first.boost.id}`));

    const again = await boostReads(booster, note.id, "statuses");
    expect(again.reads).toBe(1);
    expect(again.boost).toEqual(first.boost);
  });

  it("wraps a remote status without reading it again", async () => {
    patchD1();
    const author = await remoteActor("boost-reads-remote");
    const uri = `${new URL(author.actorUri).origin}/notes/boost-reads`;
    expect(
      await author.send({
        id: `${uri}/activity`,
        type: "Create",
        object: {
          id: uri,
          type: "Note",
          attributedTo: author.actorUri,
          content: "<p>boost me</p>",
          published: "2026-10-20T00:00:00.000Z",
          to: [PUBLIC],
          cc: [],
        },
      }),
    ).toBe(202);
    const row = await env.DB.prepare("SELECT id FROM remote_statuses WHERE object_uri = ?")
      .bind(uri)
      .first<{ id: string }>();
    const noteId = row?.id ?? "";

    const booster = "boost-reads-remote-fan@example.com";
    const { boost, reads } = await boostReads(booster, noteId, "remote_statuses");
    expect(reads).toBe(1);
    expect(boost.reblog?.id).toBe(noteId);
    expect(boost).toEqual(await call(booster, `/api/v1/statuses/${boost.id}`));
  });
});
