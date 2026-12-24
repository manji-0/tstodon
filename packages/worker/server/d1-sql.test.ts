import { sql } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import { compileStatement, inJsonList, jsonValues } from "./db/builder";
import * as t from "./db/schema";
import { D1_MAX_BOUND_PARAMETERS, jsonStringArray } from "./d1";

describe("membership in a JSON list", () => {
  // Historical cfwdon trap: trending cache size 200 > D1_MAX_BOUND_PARAMETERS.
  it("binds one value whatever the list's size", () => {
    const json = jsonStringArray(
      Array.from({ length: D1_MAX_BOUND_PARAMETERS * 2 }, (_, i) => `status-${i}`),
    );
    expect(compileStatement(sql`SELECT 1 WHERE 'a' IN ${jsonValues(json)}`).params).toEqual([json]);
    expect(compileStatement(inJsonList(t.statuses.id, json)).params).toEqual([json]);
  });

  it("jsonStringArray encodes values as JSON text", () => {
    expect(jsonStringArray(["a", "b"])).toBe('["a","b"]');
    expect(jsonStringArray([])).toBe("[]");
    expect(jsonStringArray(['quote"here'])).toBe('["quote\\"here"]');
  });
});
