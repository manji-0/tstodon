# Drizzle conventions

<!-- constrained-by ./adr-drizzle-d1-execution.md -->
<!-- constrained-by ./adr-json-each-membership.md -->
<!-- constrained-by ./adr-wrangler-migrations-sot.md -->
<!-- constrained-by ./d1-writes.md -->

How to write a D1 statement in the Worker. The reasons are in the [ADR](./adr-drizzle-d1-execution.md).

## Write a statement

```ts
export const findIpBlock = (id: string) =>
  qb.select({ id: t.ipBlocks.id }).from(t.ipBlocks).where(eq(t.ipBlocks.id, id));

const rows = await queryTyped(db, findIpBlock(id), IpBlockRow);
```

| Statement                                                                                                 | Write it with                                               |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| One table or plain joins, simple conditions                                                               | `qb` (`db/builder.ts`)                                      |
| CTE, `UNION`, `INSERT OR IGNORE`, `INSERT … SELECT`, `CROSS JOIN`, correlated subquery in the select list | A `sql` template                                            |
| A condition several statements share                                                                      | A function that returns `SQL`, with its values in it        |
| Several statements that must hold together                                                                | `runTypedBatch`, or `d1PrepareTyped` for each in `db.batch` |

The keys of a select are the column names the Zod row schema reads (`account_id`, not `accountId`).

## Values

| Case                                  | Use                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| A value                               | `${value}`, or the builder's `eq(column, value)`: bound                        |
| A constant in a condition             | `literal("Accepted")`, or its text in the template, so a partial index applies |
| A list of any length                  | `inJsonList(column, jsonStringArray(ids))`, or `IN ${jsonValues(json)}`        |
| A column or table name chosen by code | `t.*`; `sql.raw` only for a constant of the code, never for input              |

## Change the schema

1. Add a migration in `packages/worker/app/db/migrations/`.
2. Run `pnpm db:schema` and commit `packages/worker/server/db/schema.ts` with it.

`schema.ts` holds columns, types, nullability and defaults. Indexes, foreign keys, triggers and checks are only in the migrations.

## Check a plan

`queryPlan(statement)` (`packages/worker/test/query-plan.ts`) returns the lines of SQLite's plan, for a test that pins the index a statement must use.
