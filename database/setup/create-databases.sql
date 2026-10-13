-- =============================================================================
-- AfriCart local PostgreSQL setup (run by setup-local-postgres.ps1 as "postgres")
-- Safe to run again: everything is created only if missing.
-- =============================================================================
\echo
\echo Creating the AfriCart database user (africart_app) and databases...

-- The application's own login: not a superuser (least privilege).
SELECT format('CREATE ROLE africart_app WITH LOGIN PASSWORD %L', :'app_password')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'africart_app') \gexec
-- Keep the password in step with backend/.env on re-runs.
SELECT format('ALTER ROLE africart_app WITH LOGIN PASSWORD %L', :'app_password') \gexec

-- template0 (not the default template1) so that another open tool such as pgAdmin
-- cannot block the copy with "source database is being accessed by other users".
SELECT 'CREATE DATABASE africart_dev OWNER africart_app TEMPLATE template0'
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'africart_dev') \gexec
SELECT 'CREATE DATABASE africart_test OWNER africart_app TEMPLATE template0'
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'africart_test') \gexec

-- PostGIS needs a superuser to install, so the extensions are enabled here once.
\connect africart_dev
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
SELECT 'africart_dev ready - PostGIS ' || extversion AS status FROM pg_extension WHERE extname = 'postgis';

\connect africart_test
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
SELECT 'africart_test ready - PostGIS ' || extversion AS status FROM pg_extension WHERE extname = 'postgis';

-- -----------------------------------------------------------------------------
-- One-off tidy-up: remove the EMPTY arova_dev / arova_test databases and the
-- arova_app user left by an earlier setup run (when the project was briefly
-- renamed). Databases that contain any tables are left untouched.
-- -----------------------------------------------------------------------------
\connect postgres
SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'arova_dev') AS has_arova_dev \gset
\if :has_arova_dev
  \connect arova_dev
  SELECT count(*) = 0 AS arova_dev_empty FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'spatial_ref_sys' \gset
  \connect postgres
  \if :arova_dev_empty
    DROP DATABASE arova_dev;
    \echo Removed the empty leftover database arova_dev.
  \else
    \echo Kept arova_dev because it contains tables.
  \endif
\endif
SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'arova_test') AS has_arova_test \gset
\if :has_arova_test
  \connect arova_test
  SELECT count(*) = 0 AS arova_test_empty FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'spatial_ref_sys' \gset
  \connect postgres
  \if :arova_test_empty
    DROP DATABASE arova_test;
    \echo Removed the empty leftover database arova_test.
  \endif
\endif
SELECT format('DROP ROLE %I', rolname) FROM pg_roles
 WHERE rolname = 'arova_app'
   AND NOT EXISTS (SELECT 1 FROM pg_database WHERE datname IN ('arova_dev', 'arova_test')) \gexec

\echo
\echo AfriCart databases are ready.
