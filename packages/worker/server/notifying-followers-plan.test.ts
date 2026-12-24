import { describe, expect, it } from "vite-plus/test";
import { queryPlan } from "../test/query-plan";
import type { Statement } from "./db/builder";
import { listNotifyingFollowers, listNotifyingFollowersAmong } from "./db/queries/follows";
import {
  findNotifyingRemoteFollow,
  listNotifyingRemoteFollowers,
} from "./db/queries/outbound-follows";

/** The searches of `blocks` and `mutes` in the plan of `statement`. */
const blockAndMuteSearches = async (statement: Statement): Promise<string[]> =>
  (await queryPlan(statement)).filter((detail) => /^SEARCH (b|m) /.test(detail));

const page = listNotifyingFollowers("x", "x", "x", "x", "x", 50);

// D1 keeps no `sqlite_stat1`, so SQLite would seek a block or mute of a
// mentioned account by its target and read every account that blocks or
// mutes it, once per follower. Each must be sought by the follower instead,
// whose own blocks and mutes are few.
describe("the notifying-follower queries' plans", () => {
  it.each([
    ["listNotifyingFollowers", page],
    ["listNotifyingFollowersAmong", listNotifyingFollowersAmong("x", "x", "x", "x", "[]")],
    ["listNotifyingRemoteFollowers", listNotifyingRemoteFollowers("x", "x", "x", "x", "x", 50)],
    ["findNotifyingRemoteFollow", findNotifyingRemoteFollow("x", "x", "x", "x")],
  ])("%s seeks blocks and mutes by the follower", async (_name, statement) => {
    const searches = await blockAndMuteSearches(statement);
    expect(searches.length).toBeGreaterThan(0);
    for (const search of searches) {
      expect(search).toMatch(/\((blocker_account_id|account_id)=\?/);
    }
  });
});

// A local note's notifying followers are read a page at a time after a
// follow id, so each page must seek the author's follows from that id in id
// order, not read and sort all of them.
describe("the local notifying-follower page's plan", () => {
  it("seeks the author's follows from the page's follow id, in id order", async () => {
    const plan = await queryPlan(page);
    expect(plan).toContain(
      "SEARCH f USING INDEX idx_follows_target_id (target_account_id=? AND id>?)",
    );
    expect(plan.filter((detail) => detail.includes("TEMP B-TREE"))).toEqual([]);
  });
});

// A direct note's addressed followers are a handful of accounts; their
// follows must be sought by each one, not by scanning the author's.
describe("the addressed notifying-follower query's plan", () => {
  it("seeks each addressed account's follow, reading no other follower", async () => {
    const plan = await queryPlan(listNotifyingFollowersAmong("x", "x", "x", "x", "[]"));
    const follows = plan.filter((detail) => / f( |$)/.test(detail));
    expect(follows).toHaveLength(1);
    expect(follows[0]).toMatch(/^SEARCH f USING INDEX \w+ \(follower_account_id=\? AND /);
  });
});
