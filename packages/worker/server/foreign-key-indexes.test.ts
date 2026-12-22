import { env } from "cloudflare:test";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { parseRows } from "./d1";

/**
 * Deleting a row makes SQLite look up its children by each foreign key that
 * names its table. Without an index that starts with the key's column, every
 * such delete reads the whole child table.
 */
it("indexes every foreign key by its column", async () => {
  const { results } = await env.DB.prepare(
    `SELECT t.name || '.' || f."from" AS key
     FROM sqlite_schema t JOIN pragma_foreign_key_list(t.name) f
     WHERE t.type = 'table' AND f.seq = 0 AND NOT EXISTS (
       SELECT 1 FROM pragma_index_list(t.name) i JOIN pragma_index_info(i.name) c
       WHERE c.seqno = 0 AND c.name = f."from"
     ) AND NOT EXISTS (
       SELECT 1 FROM pragma_table_info(t.name) p WHERE p.name = f."from" AND p.pk = 1
     )
     ORDER BY key`,
  ).all();

  expect(parseRows(z.object({ key: z.string() }), results).map((row) => row.key)).toEqual([]);
});
