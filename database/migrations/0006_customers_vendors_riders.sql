-- =============================================================================
-- 0006  Actors: customers + addresses, vendors + shops + themes, riders
-- =============================================================================

CREATE TYPE vendor_status AS ENUM ('PENDING_APPROVAL', 'ACTIVE', 'REJECTED', 'SUSPENDED', 'INACTIVE');
CREATE TYPE rider_account_status AS ENUM ('PENDING_VERIFICATION', 'ACTIVE', 'INACTIVE', 'SUSPENDED');
CREATE TYPE rider_availability AS ENUM ('OFFLINE', 'ONLINE', 'ON_DELIVERY');
CREATE TYPE vehicle_type AS ENUM ('MOTORBIKE', 'BICYCLE', 'CAR', 'VAN', 'TUK_TUK');
CREATE TYPE document_review_status AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TYPE vendor_document_type AS ENUM ('NATIONAL_ID_FRONT', 'NATIONAL_ID_BACK', 'BUSINESS_PERMIT', 'KRA_PIN', 'OTHER');
CREATE TYPE rider_document_type AS ENUM (
  'NATIONAL_ID_FRONT', 'NATIONAL_ID_BACK', 'PROFILE_PHOTO', 'DRIVING_LICENCE', 'VEHICLE_LOGBOOK', 'INSURANCE', 'OTHER');
CREATE TYPE request_status AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- =============================================================================
-- Customers
-- =============================================================================
CREATE TABLE customers (
  user_id            uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  county_id          smallint REFERENCES counties (id) ON DELETE RESTRICT,
  sub_county_id      integer,
  default_address_id uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (sub_county_id, county_id) REFERENCES sub_counties (id, county_id)
);
SELECT attach_updated_at('customers');

-- Saved delivery addresses. These are the ONLY customer locations stored:
-- no live location trail is kept for customers.
CREATE TABLE addresses (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  customer_id           uuid NOT NULL REFERENCES customers (user_id) ON DELETE CASCADE,
  label                 text NOT NULL DEFAULT 'Home' CHECK (char_length(label) BETWEEN 1 AND 40),
  location              geography(Point, 4326) NOT NULL,
  county_id             smallint NOT NULL REFERENCES counties (id) ON DELETE RESTRICT,
  sub_county_id         integer,
  address_line          text NOT NULL CHECK (char_length(address_line) BETWEEN 3 AND 200),
  landmark              text,
  delivery_instructions text CHECK (char_length(delivery_instructions) <= 300),
  is_default            boolean NOT NULL DEFAULT false,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  deleted_at            timestamptz,
  FOREIGN KEY (sub_county_id, county_id) REFERENCES sub_counties (id, county_id)
);
SELECT attach_updated_at('addresses');
CREATE INDEX addresses_location_gix ON addresses USING gist (location);
CREATE INDEX addresses_customer_idx ON addresses (customer_id) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX addresses_one_default ON addresses (customer_id) WHERE is_default AND deleted_at IS NULL;

ALTER TABLE customers
  ADD CONSTRAINT customers_default_address_fk
  FOREIGN KEY (default_address_id) REFERENCES addresses (id) ON DELETE SET NULL
  DEFERRABLE INITIALLY DEFERRED;

-- =============================================================================
-- Vendors and shops
-- =============================================================================
CREATE TABLE vendors (
  user_id               uuid PRIMARY KEY REFERENCES users (id) ON DELETE RESTRICT,
  account_status        vendor_status NOT NULL DEFAULT 'PENDING_APPROVAL',
  -- National ID: AES-256-GCM ciphertext + keyed hash for uniqueness; last 4 digits for display.
  national_id_encrypted bytea NOT NULL,
  national_id_hash      text NOT NULL UNIQUE,
  national_id_last4     text NOT NULL CHECK (national_id_last4 ~ '^[0-9]{4}$'),
  kra_pin               text CHECK (kra_pin ~ '^[AP][0-9]{9}[A-Z]$'),
  business_reg_no       text,
  approved_by           uuid REFERENCES users (id) ON DELETE RESTRICT,
  approved_at           timestamptz,
  rejection_reason      text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (account_status <> 'REJECTED' OR rejection_reason IS NOT NULL)
);
SELECT attach_updated_at('vendors');
CREATE INDEX vendors_status_idx ON vendors (account_status, created_at DESC);

CREATE TABLE vendor_documents (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  vendor_id     uuid NOT NULL REFERENCES vendors (user_id) ON DELETE RESTRICT,
  type          vendor_document_type NOT NULL,
  storage_key   text NOT NULL UNIQUE,             -- private bucket; served only via signed URLs
  mime_type     text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes    integer NOT NULL CHECK (size_bytes > 0),
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  review_status document_review_status NOT NULL DEFAULT 'PENDING',
  reviewed_by   uuid REFERENCES users (id) ON DELETE RESTRICT,
  reviewed_at   timestamptz,
  review_note   text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX vendor_documents_vendor_idx ON vendor_documents (vendor_id);

CREATE TABLE shops (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  vendor_id           uuid NOT NULL UNIQUE REFERENCES vendors (user_id) ON DELETE RESTRICT,
  -- Business rule 3: shop names are unique across the platform (case-insensitive, citext).
  name                citext NOT NULL UNIQUE CHECK (char_length(btrim(name)) BETWEEN 2 AND 80),
  slug                slug NOT NULL UNIQUE,
  description         text CHECK (char_length(description) <= 1000),
  primary_category_id integer NOT NULL REFERENCES categories (id) ON DELETE RESTRICT,
  phone_e164          phone_ke,
  location            geography(Point, 4326) NOT NULL,
  county_id           smallint NOT NULL REFERENCES counties (id) ON DELETE RESTRICT,
  sub_county_id       integer,
  address_text        text NOT NULL CHECK (char_length(address_text) BETWEEN 3 AND 200),
  is_open             boolean NOT NULL DEFAULT false,   -- the vendor's ACTIVE / INACTIVE button
  logo_key            text,
  banner_key          text,
  rating_avg          numeric(3, 2) NOT NULL DEFAULT 0 CHECK (rating_avg BETWEEN 0 AND 5),
  rating_count        integer NOT NULL DEFAULT 0 CHECK (rating_count >= 0),
  location_locked_at  timestamptz,                      -- set on approval; changes need a request
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,
  FOREIGN KEY (sub_county_id, county_id) REFERENCES sub_counties (id, county_id)
);
SELECT attach_updated_at('shops');
CREATE INDEX shops_location_gix ON shops USING gist (location);
CREATE INDEX shops_county_idx ON shops (county_id);
CREATE INDEX shops_category_idx ON shops (primary_category_id);
CREATE INDEX shops_name_trgm ON shops USING gin (name gin_trgm_ops);

CREATE TABLE shop_operating_hours (
  shop_id     uuid NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  day_of_week smallint NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),   -- 0 = Sunday
  opens_at    time NOT NULL,
  closes_at   time NOT NULL,      -- closes_at < opens_at means the shop closes after midnight
  is_closed   boolean NOT NULL DEFAULT false,
  PRIMARY KEY (shop_id, day_of_week),
  CHECK (opens_at <> closes_at)
);

-- The registered shop location can only change through an approved request.
CREATE TABLE shop_location_change_requests (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  shop_id           uuid NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  new_location      geography(Point, 4326) NOT NULL,
  new_county_id     smallint NOT NULL REFERENCES counties (id),
  new_sub_county_id integer,
  new_address_text  text NOT NULL,
  reason            text NOT NULL,
  status            request_status NOT NULL DEFAULT 'PENDING',
  reviewed_by       uuid REFERENCES users (id) ON DELETE RESTRICT,
  reviewed_at       timestamptz,
  review_note       text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (new_sub_county_id, new_county_id) REFERENCES sub_counties (id, county_id)
);
CREATE UNIQUE INDEX shop_location_one_pending ON shop_location_change_requests (shop_id) WHERE status = 'PENDING';

-- -----------------------------------------------------------------------------
-- Shop theming: data only (validated colours + uploaded images). No CSS/HTML/JS.
-- -----------------------------------------------------------------------------
CREATE TABLE theme_presets (
  id               integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  name             text NOT NULL UNIQUE,
  primary_color    hex_color NOT NULL,
  secondary_color  hex_color NOT NULL,
  accent_color     hex_color NOT NULL,
  button_color     hex_color NOT NULL,
  text_color       hex_color NOT NULL,
  background_color hex_color NOT NULL,
  is_default       boolean NOT NULL DEFAULT false,
  is_active        boolean NOT NULL DEFAULT true,
  created_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
SELECT attach_updated_at('theme_presets');
CREATE UNIQUE INDEX theme_presets_one_default ON theme_presets (is_default) WHERE is_default;

CREATE TABLE vendor_themes (
  shop_id          uuid PRIMARY KEY REFERENCES shops (id) ON DELETE CASCADE,
  preset_id        integer REFERENCES theme_presets (id) ON DELETE SET NULL,
  primary_color    hex_color NOT NULL,
  secondary_color  hex_color NOT NULL,
  accent_color     hex_color NOT NULL,
  button_color     hex_color NOT NULL,
  text_color       hex_color NOT NULL,
  background_color hex_color NOT NULL,
  contrast_report  jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Super Admin can disable an inappropriate theme; the platform default is shown instead.
  is_disabled      boolean NOT NULL DEFAULT false,
  disabled_reason  text,
  updated_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT is_disabled OR disabled_reason IS NOT NULL)
);
SELECT attach_updated_at('vendor_themes');

-- =============================================================================
-- Riders
-- =============================================================================
CREATE TABLE riders (
  user_id               uuid PRIMARY KEY REFERENCES users (id) ON DELETE RESTRICT,
  account_status        rider_account_status NOT NULL DEFAULT 'PENDING_VERIFICATION',
  availability          rider_availability NOT NULL DEFAULT 'OFFLINE',
  vehicle_type          vehicle_type NOT NULL,
  plate_number          text CHECK (plate_number ~ '^[A-Z0-9 ]{4,12}$'),
  driving_licence_no    text,
  national_id_encrypted bytea NOT NULL,
  national_id_hash      text NOT NULL UNIQUE,
  national_id_last4     text NOT NULL CHECK (national_id_last4 ~ '^[0-9]{4}$'),
  county_id             smallint NOT NULL REFERENCES counties (id) ON DELETE RESTRICT,
  sub_county_id         integer,
  rating_avg            numeric(3, 2) NOT NULL DEFAULT 0 CHECK (rating_avg BETWEEN 0 AND 5),
  rating_count          integer NOT NULL DEFAULT 0 CHECK (rating_count >= 0),
  approved_by           uuid REFERENCES users (id) ON DELETE RESTRICT,
  approved_at           timestamptz,
  rejection_reason      text,
  last_online_at        timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (sub_county_id, county_id) REFERENCES sub_counties (id, county_id),
  -- Only verified, active riders can be online (business rule, enforced in the database too).
  CHECK (availability = 'OFFLINE' OR account_status = 'ACTIVE'),
  -- Motor vehicles need a plate and licence.
  CHECK (vehicle_type = 'BICYCLE' OR (plate_number IS NOT NULL AND driving_licence_no IS NOT NULL))
);
SELECT attach_updated_at('riders');
CREATE UNIQUE INDEX riders_plate_key ON riders (plate_number) WHERE plate_number IS NOT NULL;
CREATE INDEX riders_status_idx ON riders (account_status, availability);

CREATE TABLE rider_documents (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  rider_id      uuid NOT NULL REFERENCES riders (user_id) ON DELETE RESTRICT,
  type          rider_document_type NOT NULL,
  storage_key   text NOT NULL UNIQUE,
  mime_type     text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes    integer NOT NULL CHECK (size_bytes > 0),
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  review_status document_review_status NOT NULL DEFAULT 'PENDING',
  reviewed_by   uuid REFERENCES users (id) ON DELETE RESTRICT,
  reviewed_at   timestamptz,
  review_note   text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rider_documents_rider_idx ON rider_documents (rider_id);

-- Latest known position per rider (one row each). Written only while ONLINE / ON_DELIVERY.
CREATE TABLE rider_locations (
  rider_id    uuid PRIMARY KEY REFERENCES riders (user_id) ON DELETE CASCADE,
  location    geography(Point, 4326) NOT NULL,
  heading_deg real CHECK (heading_deg >= 0 AND heading_deg < 360),
  speed_mps   real CHECK (speed_mps >= 0),
  accuracy_m  real CHECK (accuracy_m >= 0),
  recorded_at timestamptz NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
SELECT attach_updated_at('rider_locations');
CREATE INDEX rider_locations_gix ON rider_locations USING gist (location);
