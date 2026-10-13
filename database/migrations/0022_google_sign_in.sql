-- =============================================================================
-- 0022  Sign in with Google (customers)
-- =============================================================================
-- A customer may sign up with Google: the account then has no password and, until
-- the customer adds it, no phone number. The app asks for the phone before the
-- first checkout (the API refuses checkout without one: PHONE_REQUIRED).
-- Sellers, riders and admins still register with email, phone and password.

ALTER TABLE users ALTER COLUMN phone_e164 DROP NOT NULL;
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;

-- Google's stable account ID ("sub"), never the email (emails can change hands).
ALTER TABLE users ADD COLUMN google_sub text CHECK (google_sub IS NULL OR char_length(google_sub) BETWEEN 1 AND 255);
CREATE UNIQUE INDEX users_google_sub_key ON users (google_sub) WHERE google_sub IS NOT NULL AND deleted_at IS NULL;

-- Every account keeps at least one way to sign in.
ALTER TABLE users ADD CONSTRAINT users_sign_in_method CHECK (password_hash IS NOT NULL OR google_sub IS NOT NULL);
