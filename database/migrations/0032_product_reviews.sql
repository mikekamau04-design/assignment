-- =============================================================================
-- 0032  Product reviews (UPDATE-10)
-- =============================================================================
-- A rating can now be about a product, as well as a shop or a rider. The same rules
-- apply: only customers who received it (a delivered shop part of their order), within
-- ratings.window_days of delivery, once per order and product. Review text uses the
-- same reviews table: automatic contact-detail flagging, reports and admin moderation.

ALTER TABLE ratings ADD COLUMN product_id uuid REFERENCES products (id) ON DELETE RESTRICT;

-- "Rates exactly one target" now counts the product too. (The original check was
-- created without a name, so it is found by its definition.)
DO $$
DECLARE
  old_check text;
BEGIN
  SELECT conname INTO old_check FROM pg_constraint
   WHERE conrelid = 'ratings'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%num_nonnulls%';
  IF old_check IS NOT NULL THEN
    EXECUTE format('ALTER TABLE ratings DROP CONSTRAINT %I', old_check);
  END IF;
END $$;
ALTER TABLE ratings ADD CONSTRAINT ratings_one_target CHECK (num_nonnulls(shop_id, rider_id, product_id) = 1);

CREATE UNIQUE INDEX ratings_once_per_product ON ratings (order_id, product_id) WHERE product_id IS NOT NULL;
CREATE INDEX ratings_product_idx ON ratings (product_id, created_at DESC) WHERE product_id IS NOT NULL;

ALTER TABLE products
  ADD COLUMN rating_avg   numeric(3, 2) NOT NULL DEFAULT 0 CHECK (rating_avg BETWEEN 0 AND 5),
  ADD COLUMN rating_count integer NOT NULL DEFAULT 0 CHECK (rating_count >= 0);

-- Keep the averages equal to the real average of real ratings (now products too).
CREATE OR REPLACE FUNCTION ratings_refresh_aggregate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.shop_id IS NOT NULL THEN
    UPDATE shops s
       SET rating_count = agg.n, rating_avg = round(agg.avg_stars, 2)
      FROM (SELECT count(*) AS n, avg(stars) AS avg_stars FROM ratings WHERE shop_id = NEW.shop_id) agg
     WHERE s.id = NEW.shop_id;
  ELSIF NEW.rider_id IS NOT NULL THEN
    UPDATE riders r
       SET rating_count = agg.n, rating_avg = round(agg.avg_stars, 2)
      FROM (SELECT count(*) AS n, avg(stars) AS avg_stars FROM ratings WHERE rider_id = NEW.rider_id) agg
     WHERE r.user_id = NEW.rider_id;
  ELSE
    UPDATE products p
       SET rating_count = agg.n, rating_avg = round(agg.avg_stars, 2)
      FROM (SELECT count(*) AS n, avg(stars) AS avg_stars FROM ratings WHERE product_id = NEW.product_id) agg
     WHERE p.id = NEW.product_id;
  END IF;
  RETURN NULL;
END
$$;
