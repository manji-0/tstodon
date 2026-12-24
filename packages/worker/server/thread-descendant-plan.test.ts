import { describe, expect, it } from "vite-plus/test";
import { queryPlan } from "../test/query-plan";
import { listThreadDescendantIds } from "./db/queries/statuses";

describe("thread descendant tree statement", () => {
  it.each(["Local", "Remote"])("seeks statuses for a %s root instead of scanning", async (kind) => {
    const plan = await queryPlan(
      listThreadDescendantIds(kind, "root", "https://example.com/users/", 40, 2000),
    );
    expect(plan.filter((detail) => /^SCAN (s|rs|a)\b/.test(detail))).toEqual([]);
  });
});
