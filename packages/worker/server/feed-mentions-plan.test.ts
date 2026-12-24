import { sql } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import { queryPlan } from "../test/query-plan";
import { mentionsBlockedOrMutedSql } from "./followed-feed";

/** The mention table searches in the plan of a feed row filtered by the mention check. */
const mentionSearches = async (
  table: string,
  status: Parameters<typeof mentionsBlockedOrMutedSql>[2],
): Promise<string[]> => {
  const mentions = mentionsBlockedOrMutedSql("viewer", "2026-01-01T00:00:00.000Z", status);
  const details = await queryPlan(sql`SELECT id FROM ${sql.raw(table)} WHERE NOT ${mentions}`);
  return details.filter((detail) => detail.startsWith("SEARCH m "));
};

// A viewer with thousands of mutes must not cost a feed one mention seek per
// mute per row: each status's mentions are sought by its id, then checked
// against the viewer's blocks and mutes, gathered once.
describe("the feed mention check's plan", () => {
  it.each([
    ["statuses", { local: sql`statuses.id` }],
    ["remote_statuses", { remote: sql`remote_statuses.id` }],
  ] as const)("seeks %s mentions by status id only", async (table, status) => {
    const searches = await mentionSearches(table, status);
    expect(searches).toHaveLength(2);
    for (const search of searches) {
      expect(search).toMatch(/\(status_id=\?\)$/);
    }
  });
});
