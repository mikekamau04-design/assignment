-- =============================================================================
-- 0013  Rider vehicle details and live-location freshness
-- =============================================================================
-- Customers identify their rider by photo, name, plate and vehicle ("blue Boxer").

ALTER TABLE riders
  ADD COLUMN vehicle_make  text CHECK (char_length(vehicle_make) <= 40),
  ADD COLUMN vehicle_color text CHECK (char_length(vehicle_color) <= 30);

-- Finding riders whose position is fresh enough to receive delivery offers.
CREATE INDEX rider_locations_recorded_idx ON rider_locations (recorded_at DESC);
