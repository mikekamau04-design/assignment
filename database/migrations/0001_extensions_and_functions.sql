-- =============================================================================
-- 0001  Extensions, shared domains and helper functions
-- =============================================================================
-- PostGIS must be installed on the server by a superuser (see setup guide Step 8).
-- CREATE EXTENSION IF NOT EXISTS is a no-op when it is already enabled.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS postgis;

-- -----------------------------------------------------------------------------
-- uuidv7(): time-ordered UUIDs (index-friendly, not guessable like 1, 2, 3).
-- Native in PostgreSQL 18. This fallback keeps the schema portable to 16/17
-- managed hosts; on 18 the built-in pg_catalog.uuidv7() is used.
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('uuidv7()') IS NULL THEN
    EXECUTE $fn$
      CREATE FUNCTION public.uuidv7() RETURNS uuid
      LANGUAGE sql VOLATILE PARALLEL SAFE AS $body$
        SELECT encode(
                 set_bit(
                   set_bit(
                     overlay(uuid_send(gen_random_uuid())
                             PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
                             FROM 1 FOR 6),
                     52, 1),
                   53, 1),
                 'hex')::uuid
      $body$
    $fn$;
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- Domains: validation rules defined once and reused by every table.
-- -----------------------------------------------------------------------------
-- Kenyan mobile numbers in E.164 form: +2547XXXXXXXX or +2541XXXXXXXX
CREATE DOMAIN phone_ke AS text CHECK (VALUE ~ '^\+254(1|7)[0-9]{8}$');
-- Money in cents (KES x 100). Never floating point.
CREATE DOMAIN money_cents AS bigint CHECK (VALUE >= 0);
-- Rates in basis points: 100 = 1%, 10000 = 100%.
CREATE DOMAIN rate_bps AS integer CHECK (VALUE BETWEEN 0 AND 10000);
-- Upper-case #RRGGBB colours only (vendor themes cannot inject CSS or URLs).
CREATE DOMAIN hex_color AS text CHECK (VALUE ~ '^#[0-9A-F]{6}$');
-- URL-safe identifiers for shops, categories, etc.
CREATE DOMAIN slug AS text CHECK (VALUE ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(VALUE) <= 100);

-- -----------------------------------------------------------------------------
-- updated_at maintenance
-- -----------------------------------------------------------------------------
CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

CREATE FUNCTION attach_updated_at(tbl regclass) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format(
    'CREATE TRIGGER set_updated_at BEFORE UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
    tbl);
END
$$;

-- -----------------------------------------------------------------------------
-- Append-only tables (ledger, audit log, commissions, ratings, history).
-- UPDATE, DELETE and TRUNCATE raise an error. Corrections are new rows.
-- -----------------------------------------------------------------------------
CREATE FUNCTION prevent_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on "%" is not allowed: this table is append-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END
$$;

CREATE FUNCTION make_append_only(tbl regclass) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format(
    'CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION prevent_mutation()',
    tbl);
  EXECUTE format(
    'CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON %s FOR EACH STATEMENT EXECUTE FUNCTION prevent_mutation()',
    tbl);
END
$$;
