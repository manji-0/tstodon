import { describe, expect, it } from "vite-plus/test";
import { queryPlan } from "../test/query-plan";
import { findRemoteCustomEmojis } from "./db/queries/remote-custom-emojis";
import { remoteEmojiDomainPageSql, remoteEmojiPageSql } from "./remote-custom-emoji-store";

const PRIMARY_KEY = "sqlite_autoindex_remote_custom_emojis_1";

describe("the remote custom emoji reads", () => {
  // A page renders its emoji with one statement: a primary-key seek for each
  // (domain, shortcode) its posts and profiles write, whatever the table holds.
  it("seeks each emoji a page writes by its primary key", async () => {
    const plan = await queryPlan(findRemoteCustomEmojis(JSON.stringify([["a.example", "blob"]])));

    expect(plan).toContainEqual(`SEARCH r USING INDEX ${PRIMARY_KEY} (domain=? AND shortcode=?)`);
    expect(plan.filter((detail) => /^SCAN r\b/.test(detail))).toEqual([]);
  });

  // The admin's list reads a page from where the last one ended, in the
  // primary key's order.
  it("walks the admin's list of remote emoji by its primary key", async () => {
    const all = await queryPlan(remoteEmojiPageSql({ domain: "a", shortcode: "b" }, null, 26));
    const ofDomain = await queryPlan(remoteEmojiDomainPageSql("a", "", null, 26));

    expect(all).toEqual([
      `SEARCH remote_custom_emojis USING INDEX ${PRIMARY_KEY} ((domain,shortcode)>(?,?))`,
    ]);
    expect(ofDomain).toEqual([
      `SEARCH remote_custom_emojis USING INDEX ${PRIMARY_KEY} (domain=? AND shortcode>?)`,
    ]);
  });
});
