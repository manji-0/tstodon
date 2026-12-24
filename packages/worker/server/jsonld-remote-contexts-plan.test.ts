import { describe, expect, it } from "vite-plus/test";
import { queryPlan } from "../test/query-plan";
import { deleteExpiredJsonLdContextsSql, findJsonLdContextSql } from "./jsonld-remote-contexts";

describe("the fetched JSON-LD context reads", () => {
  // A forward that names a context reads it by its URL, whatever else is kept.
  it("seeks a context by its URL", async () => {
    const plan = await queryPlan(findJsonLdContextSql("u", "t"));
    expect(plan).toEqual([
      "SEARCH jsonld_contexts USING INDEX sqlite_autoindex_jsonld_contexts_1 (url=?)",
    ]);
  });

  // Storing a context forgets the expired ones by the index, not a scan.
  it("finds the expired contexts by when they were fetched", async () => {
    const plan = await queryPlan(deleteExpiredJsonLdContextsSql("t"));
    expect(plan).toEqual([
      "SEARCH jsonld_contexts USING INDEX idx_jsonld_contexts_fetched_at (fetched_at<?)",
    ]);
  });
});
