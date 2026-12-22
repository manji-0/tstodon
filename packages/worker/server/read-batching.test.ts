import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { failingReads } from "../test/d1-fault";
import { databaseBinding, readBatching } from "./read-batching";

afterEach(() => {
  vi.restoreAllMocks();
});

const valueOf = async (db: D1Database, value: number): Promise<unknown> =>
  (await db.prepare("SELECT ? AS value").bind(value).all()).results;

describe("readBatching", () => {
  it("sends the reads started together as one batch, each answered with its own rows", async () => {
    const batch = vi.spyOn(env.DB, "batch");
    const { DB } = readBatching(env);
    const rows = await Promise.all([1, 2, 3].map((value) => valueOf(DB, value)));
    expect(rows).toEqual([[{ value: 1 }], [{ value: 2 }], [{ value: 3 }]]);
    expect(batch.mock.calls.map(([statements]) => statements.length)).toEqual([3]);
  });

  it("fails only the read that fails", async () => {
    const { DB } = readBatching(env);
    const settled = await failingReads(
      (_sql, params) => params.includes(2),
      () => Promise.allSettled([1, 2, 3].map((value) => valueOf(DB, value))),
    );
    expect(settled.map((result) => result.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
  });

  it("sends a statement that writes on its own, though it answers rows", async () => {
    const batch = vi.spyOn(env.DB, "batch");
    const { DB } = readBatching(env);
    const [written] = await Promise.all([
      DB.prepare("INSERT INTO tags (name) VALUES (?) RETURNING name").bind("batching").all(),
      valueOf(DB, 1),
    ]);
    expect(written.results).toEqual([{ name: "batching" }]);
    expect(batch).not.toHaveBeenCalled();
  });

  it("shares nothing between requests but the binding a cache compares", () => {
    const [first, second] = [readBatching(env).DB, readBatching(env).DB];
    expect(first).not.toBe(second);
    expect(databaseBinding(first)).toBe(databaseBinding(second));
  });
});
