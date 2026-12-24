# ADR: Drizzle builds the SQL; the D1 helpers run it

<!-- supersedes ./adr-typedsql-d1-execution.md -->
<!-- supersedes ./adr-variable-timeline-sql.md -->
<!-- constrained-by ./adr-json-each-membership.md -->
<!-- constrained-by ./adr-wrangler-migrations-sot.md -->
<!-- constrained-by ./d1-writes.md -->

## Status

Accepted (2026-12-24)

## Context

The Worker had two ways to write SQL. Prisma TypedSQL generated 545 fixed statements from `prisma/sql/*.sql`, and about 360 more were strings on `db.prepare`, many built from fragments that each carried a separate list of values to bind in the right order. A fixed statement could not use a shared fragment, and neither kind was checked against the schema.

Drizzle ORM covers both: a typed builder for plain statements, and `sql` templates whose fragments hold their own values.

## Decision

- **Drizzle builds.** Plain statements use the builder (`qb`), the rest `sql` templates. Statements used by name live in `packages/worker/server/db/queries/`, one file per table; a statement only one store uses can stay in that store.
- **The D1 helpers run.** Every statement goes through `d1PrepareTyped`, `queryTyped` or `runTyped` in `packages/worker/server/typed-sql.ts`. Do not use `drizzle-orm/d1`, `void/db` or `db.transaction`.
- **Rows are parsed with Zod**, as before. Drizzle's row types say what the schema declares, not what D1 returned.
- **The schema is generated from the migrations.** `pnpm db:schema` writes `packages/worker/server/db/schema.ts`; `pnpm check`, `pnpm lint` and CI fail when it is behind. Drizzle Kit is not used, neither to pull nor to migrate.
- `drizzle-orm` stays at the version Void depends on.

## Why not Drizzle's own D1 driver

| Problem                                        | Effect                                                                                                                                                                |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| It reads selects with `.raw()`                 | [`read-batching.ts`](../../packages/worker/server/read-batching.ts) batches concurrent `.all()` reads, so each read of a page would become a D1 call of its own again |
| `void/db` opens its own session on the binding | It skips the request's batching `DB` and the `DB` a test replaces                                                                                                     |
| Its `batch` maps rows by column name           | Two joined columns with one name collapse into one                                                                                                                    |

## Traps the conversion found

Each of these type-checks and returns rows.

- **A bound constant hides a partial index.** `eq(t.statuses.kind, "LocalReblog")` binds the value, and SQLite then cannot use an index whose `WHERE` names it. Write `eq(t.statuses.kind, literal("LocalReblog"))`.
- **A correlated subquery in a single-table select list loses its table name.** Drizzle prints the outer column without its table, so `m.account_id = accounts.account_id` can compare a column with itself. Use a `sql` template for the whole statement.
- **`inArray` binds one parameter per element**, and D1 refuses more than 100. Use `inJsonList`.
- **`drizzle-kit pull` writes a SQL default as a string.** An insert names every column, so a left-out `created_at` would store the text of the default.

## Alternatives considered

| Alternative                | Why rejected                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| Drizzle with its D1 driver | The three problems above                                                                        |
| Keep Prisma TypedSQL       | No shared fragments, no schema check on `db.prepare` strings, and a local D1 needed to generate |
| Drizzle Kit migrations     | A second migration history beside Wrangler's ([ADR](./adr-wrangler-migrations-sot.md))          |

## Consequences

- An insert built with `qb` names every column of the table and gives the default itself. A new column with a default needs `pnpm db:schema` in the same change.
- The builder writes lower-case keywords and quoted names. A test that picks statements by their text uses `plainSql` (`packages/worker/test/sql-text.ts`), and a fault that matches no statement fails the test.
