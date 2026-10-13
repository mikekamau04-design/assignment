-- =============================================================================
-- 0010  Ratings, reviews, advertisements, notifications, anonymous analytics events
-- =============================================================================

CREATE TYPE review_status AS ENUM ('VISIBLE', 'HIDDEN', 'FLAGGED');
CREATE TYPE ad_placement AS ENUM ('SPLASH', 'IN_APP');
CREATE TYPE ad_slot AS ENUM ('HOME', 'FEED', 'CATEGORY');
CREATE TYPE ad_targeting AS ENUM ('NATIONWIDE', 'COUNTY');
CREATE TYPE ad_status AS ENUM ('DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED');
CREATE TYPE ad_action AS ENUM ('NONE', 'URL', 'SHOP', 'PRODUCT', 'CATEGORY');
CREATE TYPE ad_event_type AS ENUM ('IMPRESSION', 'CLICK', 'DISMISS');

-- -----------------------------------------------------------------------------
-- Ratings are permanent and tied to a delivered order: one per order per target.
-- -----------------------------------------------------------------------------
CREATE TABLE ratings (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  order_id    uuid NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES customers (user_id) ON DELETE RESTRICT,
  shop_id     uuid REFERENCES shops (id) ON DELETE RESTRICT,
  rider_id    uuid REFERENCES riders (user_id) ON DELETE RESTRICT,
  stars       smallint NOT NULL CHECK (stars BETWEEN 1 AND 5),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(shop_id, rider_id) = 1)       -- rates exactly one target
);
SELECT make_append_only('ratings');
CREATE UNIQUE INDEX ratings_once_per_shop ON ratings (order_id, shop_id) WHERE shop_id IS NOT NULL;
CREATE UNIQUE INDEX ratings_once_per_rider ON ratings (order_id, rider_id) WHERE rider_id IS NOT NULL;
CREATE INDEX ratings_shop_idx ON ratings (shop_id, created_at DESC) WHERE shop_id IS NOT NULL;
CREATE INDEX ratings_rider_idx ON ratings (rider_id, created_at DESC) WHERE rider_id IS NOT NULL;

-- Keep shops.rating_avg / riders.rating_avg equal to the real average of real ratings.
CREATE FUNCTION ratings_refresh_aggregate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.shop_id IS NOT NULL THEN
    UPDATE shops s
       SET rating_count = agg.n, rating_avg = round(agg.avg_stars, 2)
      FROM (SELECT count(*) AS n, avg(stars) AS avg_stars FROM ratings WHERE shop_id = NEW.shop_id) agg
     WHERE s.id = NEW.shop_id;
  ELSE
    UPDATE riders r
       SET rating_count = agg.n, rating_avg = round(agg.avg_stars, 2)
      FROM (SELECT count(*) AS n, avg(stars) AS avg_stars FROM ratings WHERE rider_id = NEW.rider_id) agg
     WHERE r.user_id = NEW.rider_id;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER ratings_refresh_aggregate AFTER INSERT ON ratings
  FOR EACH ROW EXECUTE FUNCTION ratings_refresh_aggregate();

CREATE TABLE reviews (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  rating_id         uuid NOT NULL UNIQUE REFERENCES ratings (id) ON DELETE RESTRICT,
  body              text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
  status            review_status NOT NULL DEFAULT 'VISIBLE',
  moderated_by      uuid REFERENCES users (id) ON DELETE RESTRICT,
  moderated_at      timestamptz,
  moderation_reason text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
SELECT attach_updated_at('reviews');

-- -----------------------------------------------------------------------------
-- Advertisements
-- -----------------------------------------------------------------------------
CREATE TABLE advertisements (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  title            text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 2 AND 80),
  description      text CHECK (char_length(description) <= 300),
  image_key        text NOT NULL,
  action_type      ad_action NOT NULL DEFAULT 'NONE',
  action_value     text,
  placement        ad_placement NOT NULL,
  in_app_slot      ad_slot,
  targeting        ad_targeting NOT NULL DEFAULT 'NATIONWIDE',
  starts_at        timestamptz NOT NULL,
  ends_at          timestamptz NOT NULL,
  display_seconds  smallint CHECK (display_seconds BETWEEN 1 AND 30),
  is_dismissible   boolean NOT NULL DEFAULT true,
  priority         smallint NOT NULL DEFAULT 0,
  status           ad_status NOT NULL DEFAULT 'DRAFT',
  created_by       uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  updated_by       uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK ((placement = 'IN_APP') = (in_app_slot IS NOT NULL)),
  CHECK (placement <> 'SPLASH' OR display_seconds IS NOT NULL),
  CHECK ((action_type = 'NONE') = (action_value IS NULL)),
  -- Only https links; no javascript:, data: or other schemes.
  CHECK (action_type <> 'URL' OR action_value ~ '^https://[^\s<>"]+$')
);
SELECT attach_updated_at('advertisements');
CREATE INDEX advertisements_serving_idx ON advertisements (placement, starts_at, ends_at) WHERE status = 'ACTIVE';

CREATE TABLE advertisement_counties (
  advertisement_id uuid NOT NULL REFERENCES advertisements (id) ON DELETE CASCADE,
  county_id        smallint NOT NULL REFERENCES counties (id) ON DELETE RESTRICT,
  PRIMARY KEY (advertisement_id, county_id)
);
CREATE INDEX advertisement_counties_county_idx ON advertisement_counties (county_id);

-- Anonymous: no user id is stored with ad events.
CREATE TABLE advertisement_events (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  advertisement_id uuid NOT NULL REFERENCES advertisements (id) ON DELETE CASCADE,
  event            ad_event_type NOT NULL,
  county_id        smallint REFERENCES counties (id),
  app              app_client,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX advertisement_events_ad_idx ON advertisement_events (advertisement_id, created_at);

-- -----------------------------------------------------------------------------
CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  type       text NOT NULL,
  title      text NOT NULL,
  body       text NOT NULL,
  data       jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at    timestamptz,
  pushed_at  timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;

-- Anonymous product-view counter for conversion analytics.
CREATE TABLE product_views (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  county_id  smallint REFERENCES counties (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX product_views_product_idx ON product_views (product_id, created_at);
