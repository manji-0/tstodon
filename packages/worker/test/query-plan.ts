import { env } from "cloudflare:test";
import { z } from "zod";
import { compileStatement, type Statement } from "../server/db/builder";

const PlanRow = z.object({ detail: z.string() });

/** The lines of SQLite's plan for `statement`. */
export const queryPlan = async (statement: Statement): Promise<string[]> => {
  const { sql, params } = compileStatement(statement);
  const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .bind(...params)
    .all();
  return z
    .array(PlanRow)
    .parse(results)
    .map((row) => row.detail);
};
