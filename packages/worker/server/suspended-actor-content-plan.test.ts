import { describe, expect, it } from "vite-plus/test";
import { queryPlan } from "../test/query-plan";
import { compileStatement } from "./db/builder";
import { upsertRemoteActor, upsertRemoteActorKeepingHandle } from "./db/queries/remote-actors";
import { purgeReadSqls } from "./suspended-actor-content";

// D1 keeps no `sqlite_stat1`, so SQLite may read a whole content table and
// seek each row's purge. Each page must walk the few purges and seek their
// actors' rows by an index.
describe("a suspended actor content purge page's plan", () => {
  it.each(
    purgeReadSqls.map((statement) => {
      const { sql } = compileStatement(statement);
      return [(sql.match(/CROSS JOIN (\w+)/) ?? sql.match(/FROM (\w+)/))?.[1], statement] as const;
    }),
  )("seeks the content by actor: %s", async (_name, statement) => {
    const details = await queryPlan(statement);
    const content = details.filter((detail) => /^(SCAN|SEARCH) (t|statuses)\b/.test(detail));
    expect(content.length).toBeGreaterThan(0);
    for (const detail of content) {
      expect(detail).toMatch(/^SEARCH (t|statuses) USING (COVERING )?INDEX /);
    }
  });
});

// Each write of a fetched actor asks whether the actor is suspended
// (`suspended_remote_actors`): it must seek the actor's rows,
// not read every suspension.
describe("a fetched actor's write", () => {
  it.each([
    [
      "upsertRemoteActor",
      upsertRemoteActor(
        "",
        "",
        "",
        "",
        null,
        "",
        "",
        "",
        "",
        "",
        null,
        null,
        null,
        null,
        null,
        null,
      ),
    ],
    [
      "upsertRemoteActorKeepingHandle",
      upsertRemoteActorKeepingHandle(
        "",
        "",
        "",
        "",
        null,
        "",
        "",
        "",
        "",
        "",
        null,
        null,
        null,
        null,
        null,
      ),
    ],
  ])("seeks the actor's suspensions: %s", async (_name, statement) => {
    const reads = (await queryPlan(statement)).filter((detail) => /^(SCAN|SEARCH) /.test(detail));
    expect(reads.length).toBeGreaterThan(0);
    for (const detail of reads) {
      expect(detail).toMatch(/^SEARCH /);
    }
  });
});
