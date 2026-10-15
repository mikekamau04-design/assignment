-- =============================================================================
-- Seed 005  Platform settings (business rules) with their default values
-- =============================================================================
-- Re-running this seed updates descriptions and limits but NEVER the value:
-- values belong to the Super Admin once the platform is running.
-- Money is in cents (KES x 100). Rates are basis points (100 = 1%).

INSERT INTO settings (key, value, value_type, min_value, max_value, category, description, is_public)
SELECT v.key, v.value::jsonb, v.value_type::setting_value_type, v.min_value, v.max_value, v.category, v.description, v.is_public
FROM (VALUES
  -- Shopping
  ('shopping.max_radius_km', '50', 'NUMBER', 1, 200, 'Shopping',
   'Customers can only buy from shops within this distance of their delivery address (km).', true),

  -- Delivery limits
  ('delivery.schedule_max_days', '7', 'INTEGER', 1, 30, 'Delivery',
   'Customers can schedule a delivery up to this many days ahead.', true),
  ('delivery.schedule_min_lead_minutes', '90', 'INTEGER', 30, 720, 'Delivery',
   'The earliest delivery slot starts at least this long from now.', true),
  ('delivery.scheduled_dispatch_lead_minutes', '45', 'INTEGER', 10, 240, 'Delivery',
   'A rider is offered a scheduled delivery this long before its slot starts.', false),
  ('delivery.max_vendors_per_order', '5', 'INTEGER', 1, 10, 'Delivery',
   'Maximum number of different shops in one checkout.', true),
  ('delivery.max_route_km', '60', 'NUMBER', 5, 300, 'Delivery',
   'Maximum total rider route (all pickups + drop-off) for one order (km).', true),
  ('delivery.rider_offer_timeout_seconds', '30', 'INTEGER', 10, 300, 'Delivery',
   'How long a rider has to accept a delivery offer before it goes to the next rider.', false),
  ('delivery.max_active_per_rider', '1', 'INTEGER', 1, 5, 'Delivery',
   'Number of deliveries a rider may carry at the same time.', false),
  ('delivery.location_ping_seconds', '15', 'INTEGER', 5, 120, 'Delivery',
   'How often the rider app sends its location while on a delivery.', true),
  ('delivery.idle_location_ping_seconds', '60', 'INTEGER', 15, 600, 'Delivery',
   'How often an online rider WITHOUT a delivery sends its location (saves battery and data).', true),
  ('delivery.rider_location_stale_seconds', '300', 'INTEGER', 60, 3600, 'Delivery',
   'A rider whose last location is older than this is not offered deliveries.', false),
  ('delivery.rider_search_radius_km', '15', 'NUMBER', 1, 100, 'Delivery',
   'How far from the first pickup to look for available riders (km).', false),
  ('delivery.no_rider_alert_minutes', '10', 'INTEGER', 1, 120, 'Delivery',
   'Alert admins when a ready order has found no rider after this many minutes.', false),
  ('delivery.code_max_attempts', '5', 'INTEGER', 3, 10, 'Delivery',
   'Wrong pickup-code or delivery-PIN attempts allowed before an admin must step in.', false),
  ('delivery.average_speed_kmh', '20', 'NUMBER', 5, 80, 'Delivery',
   'Average rider speed used for arrival-time ESTIMATES shown to customers.', true),
  ('delivery.location_retention_days', '90', 'INTEGER', 1, 365, 'Delivery',
   'Days to keep a delivery''s route trail before it is deleted (privacy).', false),

  ('delivery.road_factor', '1.3', 'NUMBER', 1, 3, 'Delivery',
   'Straight-line distance x this factor estimates road distance for fees until live map routing is used.', false),

  -- Retired 2026-10-10: delivery fees, commissions and service fees now come from versioned
  -- pricing rules (Finance > Pricing rules, table pricing_rule_versions).
  ('delivery.fee.base_cents', '10000', 'INTEGER', 0, 10000000, 'Retired',
   'Replaced by Finance > Pricing rules (versioned, effective-dated). Kept for the history of past orders.', false),
  ('delivery.fee.per_km_cents', '3000', 'INTEGER', 0, 1000000, 'Retired',
   'Replaced by Finance > Pricing rules (versioned, effective-dated). Kept for the history of past orders.', false),
  ('delivery.fee.per_extra_stop_cents', '5000', 'INTEGER', 0, 1000000, 'Retired',
   'Replaced by Finance > Pricing rules (versioned, effective-dated). Kept for the history of past orders.', false),
  ('delivery.fee.min_cents', '10000', 'INTEGER', 0, 10000000, 'Retired',
   'Replaced by Finance > Pricing rules (versioned, effective-dated). Kept for the history of past orders.', false),
  ('delivery.fee.max_cents', '150000', 'INTEGER', 0, 100000000, 'Retired',
   'Replaced by Finance > Pricing rules (versioned, effective-dated). Kept for the history of past orders.', false),

  -- Commissions and fees
  ('commission.vendor_default_bps', '1000', 'INTEGER', 0, 10000, 'Retired',
   'Replaced by Finance > Pricing rules (versioned, effective-dated). Kept for the history of past orders.', false),
  ('commission.rider_share_bps', '8000', 'INTEGER', 0, 10000, 'Retired',
   'Replaced by Finance > Pricing rules (versioned, effective-dated). Kept for the history of past orders.', false),
  ('fees.service_fee_bps', '0', 'INTEGER', 0, 2000, 'Retired',
   'Replaced by Finance > Pricing rules (versioned, effective-dated). Kept for the history of past orders.', false),
  ('fees.service_fee_flat_cents', '0', 'INTEGER', 0, 1000000, 'Retired',
   'Replaced by Finance > Pricing rules (versioned, effective-dated). Kept for the history of past orders.', false),

  -- Finance controls (Super Admin)
  ('finance.approval_threshold_cents', '500000', 'INTEGER', 0, 100000000, 'Finance',
   'Corrections and wallet adjustments of this amount or more (cents) need a second Super Admin''s approval. 500000 = KSh 5,000.', false),
  ('finance.reauth_minutes', '10', 'INTEGER', 1, 60, 'Finance',
   'How long a password re-check stays valid for sensitive money actions (minutes).', false),

  -- Products and cart
  ('products.require_approval', 'true', 'BOOLEAN', NULL, NULL, 'Products',
   'New and edited products wait for admin approval before customers can see them.', false),
  ('products.max_images', '8', 'INTEGER', 1, 20, 'Products',
   'Maximum number of photos per product.', true),
  ('cart.max_items', '50', 'INTEGER', 5, 200, 'Orders',
   'Maximum number of different products in one cart.', true),

  -- Orders
  ('orders.vendor_accept_timeout_minutes', '10', 'INTEGER', 1, 120, 'Orders',
   'Minutes a vendor has to accept a paid order before that shop''s part is auto-rejected and refunded.', false),
  ('orders.stock_reservation_minutes', '10', 'INTEGER', 2, 60, 'Orders',
   'Minutes stock is held for an unpaid order.', false),
  ('orders.customer_cancel_before_accept', 'true', 'BOOLEAN', NULL, NULL, 'Orders',
   'Customers may cancel an order until the first vendor accepts it.', true),

  -- Advertisements
  ('ads.splash_default_seconds', '5', 'INTEGER', 1, 30, 'Advertisements',
   'Default display time for splash advertisements.', true),
  ('ads.splash_max_seconds', '15', 'INTEGER', 1, 30, 'Advertisements',
   'Longest display time an admin may set for a splash advertisement.', false),
  ('ads.in_app_max_results', '5', 'INTEGER', 1, 20, 'Advertisements',
   'How many in-app advertisements one screen slot may receive (the app rotates them).', false),

  -- Search ranking weights (must each be 0..1)
  ('ranking.vendor_weights', '{"distance":0.35,"rating":0.25,"relevance":0.25,"availability":0.15}', 'JSON', NULL, NULL, 'Ranking',
   'Weights used to rank shops in search results. No shop is ever pinned to the top.', false),
  ('ranking.rider_weights', '{"distance":0.6,"rating":0.25,"acceptance":0.15}', 'JSON', NULL, NULL, 'Ranking',
   'Weights used to rank riders for delivery offers and admin search.', false),

  -- Accounts and security
  ('auth.otp_ttl_minutes', '10', 'INTEGER', 1, 60, 'Security',
   'How long an email/SMS verification code stays valid.', false),
  ('auth.otp_max_attempts', '5', 'INTEGER', 1, 10, 'Security',
   'Wrong attempts allowed per verification code.', false),
  ('security.login_max_failures', '5', 'INTEGER', 3, 20, 'Security',
   'Failed sign-ins before the account is temporarily locked.', false),
  ('security.lockout_minutes', '15', 'INTEGER', 1, 1440, 'Security',
   'How long an account stays locked after too many failed sign-ins.', false),
  ('security.auto_block_minutes', '15', 'INTEGER', 1, 1440, 'Security',
   'Length of an automatic temporary IP block. Repeat offences double it (at most 24 hours).', false),
  ('security.auto_block_enabled', 'true', 'BOOLEAN', NULL, NULL, 'Security',
   'Automatically block an IP address for a short time when its activity clearly matches abuse. Alerts are sent either way.', false),
  ('security.detection_window_minutes', '10', 'INTEGER', 1, 120, 'Security',
   'How far back automatic detection looks when counting suspicious activity from one IP address.', false),
  ('security.failed_login_ip_threshold', '30', 'INTEGER', 5, 1000,  'Security',
   'Failed sign-ins from one IP (across at least 5 different accounts) within the window that suggest password guessing. Set high: many Kenyan phone users share one IP.', false),
  ('security.forbidden_ip_threshold', '20', 'INTEGER', 5, 1000, 'Security',
   'Refused requests to restricted endpoints from one IP within the window before it is flagged (blocked at twice this).', false),
  ('security.invalid_token_ip_threshold', '20', 'INTEGER', 5, 1000, 'Security',
   'Forged or tampered sign-in tokens from one IP within the window before it is flagged (blocked at twice this).', false),
  ('security.rate_limit_block_threshold', '5', 'INTEGER', 2, 100, 'Security',
   'Times one IP can hit a rate limit within the window before it is temporarily blocked.', false),
  ('security.registrations_per_ip_hour', '15', 'INTEGER', 3, 1000, 'Security',
   'New accounts from one IP within an hour before it is flagged for review (never blocked automatically).', false),
  ('security.admin_sensitive_views_threshold', '20', 'INTEGER', 5, 500, 'Security',
   'ID numbers or documents one admin may open within the window before it is flagged as unusual admin activity.', false),
  ('security.traffic_spike_multiplier', '5', 'INTEGER', 2, 50, 'Security',
   'A minute with this many times the normal request rate (and at least 600 requests) is reported as a traffic spike.', false),
  ('security.shield_mode', '"AUTO"', 'STRING', NULL, NULL, 'Security',
   'Attack shield: AUTO follows live traffic; NORMAL, ELEVATED or UNDER_ATTACK fix the level until changed back.', false),
  ('security.shield_min_requests_per_minute', '600', 'INTEGER', 50, 1000000, 'Security',
   'The shield treats a surge as an attack only above this many requests a minute (small numbers are never a flood).', false),
  ('security.shield_calm_minutes', '10', 'INTEGER', 1, 240, 'Security',
   'In AUTO mode, minutes without warning signs before the shield steps down one level.', false),
  ('security.shield_pause_signups', 'false', 'BOOLEAN', NULL, NULL, 'Security',
   'Pause new registrations while the shield is at Under attack (existing accounts keep working).', false),
  ('security.burst_per_ip_per_ten_seconds', '150', 'INTEGER', 20, 10000, 'Security',
   'Requests one address may send in 10 seconds (halved when Elevated, a quarter Under attack). Generous: many users share one mobile-network address.', false),
  ('security.max_in_flight', '400', 'INTEGER', 20, 100000, 'Security',
   'Requests one API server handles at once before new ones get "busy, try again" (lower when the shield is raised).', false),
  ('security.overload_delay_ms', '400', 'INTEGER', 20, 10000, 'Security',
   'Server delay (event loop, milliseconds) at which new requests get "busy, try again" (lower when the shield is raised).', false),
  ('security.attack_block_threshold', '3', 'INTEGER', 1, 100, 'Security',
   'Requests with attack signatures (scanners, hacking tools, injection) from one address before it is blocked temporarily.', false),
  ('security.login_attempts_retention_days', '90', 'INTEGER', 7, 730, 'Security',
   'Sign-in attempts older than this are deleted (they hold IP addresses; keep only what is needed).', false),

  -- Payments
  ('payments.prompt_window_seconds', '180', 'INTEGER', 60, 600, 'Payments',
   'After an M-Pesa prompt is sent, the order is held at least this long so the customer can enter their PIN.', false),
  ('payments.card_window_seconds', '600', 'INTEGER', 120, 1800, 'Payments',
   'After the card payment page is opened, the order is held at least this long so the customer can finish paying.', false),

  -- Finance
  ('withdrawals.min_cents', '10000', 'INTEGER', 100, 10000000, 'Finance',
   'Smallest withdrawal a vendor or rider can request (cents).', true),
  ('withdrawals.auto_approve_max_cents', '500000', 'INTEGER', 0, 100000000, 'Finance',
   'Withdrawals up to this amount are paid without admin approval (cents).', false),

  -- Notifications and real-time (Phase 15)
  ('delivery.arriving_alert_meters', '500', 'INTEGER', 100, 5000, 'Notifications',
   'Tell the customer (and each shop) that the rider is nearby when they come within this distance (metres).', false),
  ('delivery.pickup_reminder_minutes', '10', 'INTEGER', 2, 120, 'Notifications',
   'Remind the rider when a shop has had their order ready this long and they have not arrived yet.', false),
  ('notifications.push_max_attempts', '5', 'INTEGER', 1, 20, 'Notifications',
   'How many times a push notification is retried before it is marked as failed (it stays in the in-app inbox).', false),

  -- Ratings and reviews
  ('ratings.window_days', '30', 'INTEGER', 1, 365, 'Ratings',
   'How many days after delivery a customer can rate the shops and rider of an order.', true),
  ('reviews.auto_flag_contacts', 'true', 'BOOLEAN', NULL, NULL, 'Ratings',
   'Hold reviews that contain a phone number, email address or link for moderation before they are shown.', false),

  -- Apps
  ('app.min_versions', '{"customer":"1.0.0","vendor":"1.0.0","rider":"1.0.0"}', 'JSON', NULL, NULL, 'Apps',
   'Oldest app versions allowed to use the API; older apps are asked to update.', true),

  -- Vendor theming policy
  ('themes.policy', '{"allowCustomColors":true,"allowBackgroundColor":true,"minContrastRatio":4.5}', 'JSON', NULL, NULL, 'Themes',
   'What vendors may customise in their shop theme. Minimum contrast follows WCAG AA (4.5:1).', false)
) AS v (key, value, value_type, min_value, max_value, category, description, is_public)
ON CONFLICT (key) DO UPDATE
  SET value_type  = EXCLUDED.value_type,
      min_value   = EXCLUDED.min_value,
      max_value   = EXCLUDED.max_value,
      category    = EXCLUDED.category,
      description = EXCLUDED.description,
      is_public   = EXCLUDED.is_public;
