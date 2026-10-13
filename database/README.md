# AfriCart Database

Everything needed to build the AfriCart PostgreSQL database from scratch lives here.

| Folder | Contents | Phase |
|---|---|---|
| `migrations/` | Ordered, forward-only SQL files (`0001_extensions.sql`, `0002_identity.sql`, …). Each runs in a transaction and is recorded in `schema_migrations`, so it runs exactly once. | 2 |
| `seeds/` | Idempotent reference data: roles and permissions, the 47 counties and 290 sub-counties, categories, default settings, theme presets, the platform wallet. | 2 |
| `schema/` | `schema.sql`, a generated snapshot of the full schema for reading and review (never edited by hand), plus the ERD. | 2 |
| `warehouse/` | The `africart_dw` analytics database: star schema and ETL SQL. | 14 |

## Requirements

- PostgreSQL **18** (for the native `uuidv7()`)
- Extensions: **postgis**, **pgcrypto**, **citext** and **pg_trgm**. PostGIS must be installed by a superuser. See `docs/05-vscode-setup-guide.md` Step 8.

## Databases

| Name | Used by |
|---|---|
| `africart_dev` | Local development |
| `africart_test` | Automated tests (wiped and rebuilt by the test suite) |
| `africart_dw` | Analytics warehouse (Super Admin, Data & Intelligence) |

## Commands (available from Phase 2)

```powershell
cd backend
npm run db:check          # connectivity + extensions
npm run db:migrate        # apply pending migrations
npm run db:seed           # load/refresh reference data (safe to re-run)
npm run seed:super-admin  # create the first Super Admin (prompts for credentials)
```

The design (tables, constraints, indexes, relationships) is documented in [`docs/02-database-design.md`](../docs/02-database-design.md).
