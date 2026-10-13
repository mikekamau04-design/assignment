-- =============================================================================
-- 0023  Advertisements targeted by sub-county
-- =============================================================================
-- Besides nationwide and county targeting, an advertisement can be shown only to
-- customers in chosen sub-counties (e.g. a Westlands shop's promotion).

ALTER TYPE ad_targeting ADD VALUE IF NOT EXISTS 'SUB_COUNTY';

CREATE TABLE advertisement_sub_counties (
  advertisement_id uuid    NOT NULL REFERENCES advertisements (id) ON DELETE CASCADE,
  sub_county_id    integer NOT NULL REFERENCES sub_counties (id) ON DELETE RESTRICT,
  PRIMARY KEY (advertisement_id, sub_county_id)
);
CREATE INDEX advertisement_sub_counties_sub_county_idx ON advertisement_sub_counties (sub_county_id);

-- Anonymous statistics per sub-county as well (still no user id).
ALTER TABLE advertisement_events ADD COLUMN sub_county_id integer REFERENCES sub_counties (id);
