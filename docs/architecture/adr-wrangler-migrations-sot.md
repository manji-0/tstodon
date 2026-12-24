# ADR: Wrangler D1 migrations are the schema source of truth

<!-- constrained-by ./tstodon-architecture.md#cloudflare-mapping -->
<!-- constrained-by ./adr-drizzle-d1-execution.md -->

## Status

Accepted

## Context

The Worker already applies ordered SQL under `packages/worker/app/db/migrations/` via Wrangler (local, CI vitest pool, remote deploy). The query layer (Prisma TypedSQL when this was decided, Drizzle since 2026-12-24) needs a schema too and ships its own migrate tooling.

Running two appliers against one D1 database splits history (`d1_migrations` vs the ORM's own tables), invites drift, and fights the existing vitest/miniflare setup that loads Wrangler migrations.

## Decision

1. **Author and apply** schema changes only through Wrangler: edit `packages/worker/app/db/migrations/*.sql`, then apply with `pnpm db:migrate:local` locally; `pnpm run deploy` (`void deploy --platform cloudflare`) validates the set and applies it remotely, recording it in Wrangler's `d1_migrations` table. Void lives with this decision: the directory is Void's `db/migrations` convention (under `void.config.ts` `sourceDir`), and its deploy gate refuses a migration that drops a table, index, view or trigger, renames, or writes without `WHERE` unless the file carries a standalone `-- void:allow-destructive` line (`scripts/check-migrations.mjs` runs the same gate in `pnpm lint` and CI).
2. **Regenerate the Drizzle schema** with `pnpm db:schema` in the change that adds a migration. `pnpm check` and CI fail when `packages/worker/server/db/schema.ts` is behind.
3. Do **not** use Drizzle Kit (`push`, `migrate`, `pull`) against this D1 database.

## Alternatives considered

| Alternative                   | Why rejected                                                     |
| ----------------------------- | ---------------------------------------------------------------- |
| The ORM's migrate tool as SoT | Dual history with Wrangler; breaks current test pool assumptions |
| A schema file kept by hand    | It drifts from the migrations silently                           |

## Consequences

- Reviewers treat `packages/worker/app/db/migrations/` as the deployable schema; `packages/worker/server/db/schema.ts` is derived.
- The generated schema is committed, and generating it needs no local D1: the script applies the migrations to an in-memory SQLite.
- New tables/indexes land in Wrangler SQL first, then `pnpm db:schema`.
