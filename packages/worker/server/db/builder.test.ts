import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import { compileStatement, inJsonList, qb, statement } from "./builder";
import * as t from "./schema";

describe("statement", () => {
  it("builds once and binds each call's own values", () => {
    let builds = 0;
    const find = statement<[id: string, idsJson: string, limit: number]>((id, idsJson, limit) => {
      builds += 1;
      return qb
        .select({ id: t.accounts.id })
        .from(t.accounts)
        .where(sql`${eq(t.accounts.id, id)} OR ${inJsonList(t.accounts.id, idsJson)}`)
        .limit(limit);
    });
    const first = find("1", "[2]", 3);
    const second = compileStatement(find("4", "[5]", 6));
    expect(second.params).toEqual(["4", "[5]", 6]);
    expect(compileStatement(first).params).toEqual(["1", "[2]", 3]);
    expect(compileStatement(first).sql).toBe(second.sql);
    expect(builds).toBe(1);
  });

  it("binds a value written by an insert or an update, null included", () => {
    const rename = statement<[id: string, name: string | null]>((id, name) =>
      qb
        .update(t.accounts)
        .set({ bioText: sql`${name}` })
        .where(eq(t.accounts.id, id)),
    );
    const add = statement<[id: string, username: string]>((id, username) =>
      qb
        .insert(t.accountAliases)
        .values({ id, accountId: id, acct: username, actorUri: "u", createdAt: "0" }),
    );
    expect(compileStatement(add("1", "a")).params).toEqual(["1", "1", "a", "u", "0"]);
    expect(compileStatement(rename("1", null)).params).toEqual([null, "1"]);
  });
});
