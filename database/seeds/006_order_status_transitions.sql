-- =============================================================================
-- Seed 006  Allowed status transitions (the configurable order workflow)
-- =============================================================================
-- Services refuse any status change not listed here (or disabled by an admin).
-- Inserted only if missing, so workflow changes made later are kept.

INSERT INTO order_status_transitions (scope, from_status, to_status, allowed_actors, description)
SELECT v.scope, v.from_status, v.to_status, v.actors::actor_type[], v.description
FROM (VALUES
  -- ---------------- Customer-facing order ----------------
  ('ORDER', 'PENDING_PAYMENT',       'PAYMENT_CONFIRMED',     '{SYSTEM}',                 'Payment verified with the provider'),
  ('ORDER', 'PENDING_PAYMENT',       'FAILED',                '{SYSTEM}',                 'Payment failed or reservation expired'),
  ('ORDER', 'PENDING_PAYMENT',       'CANCELLED',             '{CUSTOMER,ADMIN,SYSTEM}',  'Cancelled before payment'),
  ('ORDER', 'PAYMENT_CONFIRMED',     'ORDER_CONFIRMED',       '{SYSTEM}',                 'At least one vendor accepted'),
  ('ORDER', 'PAYMENT_CONFIRMED',     'CANCELLED',             '{CUSTOMER,ADMIN,SYSTEM}',  'Cancelled before any vendor accepted'),
  ('ORDER', 'ORDER_CONFIRMED',       'VENDOR_PREPARING',      '{SYSTEM}',                 'A vendor started preparing'),
  ('ORDER', 'ORDER_CONFIRMED',       'READY_FOR_PICKUP',      '{SYSTEM}',                 'All vendors ready without a preparing step'),
  ('ORDER', 'ORDER_CONFIRMED',       'RIDER_ASSIGNED',        '{SYSTEM,ADMIN}',           'Rider assigned early'),
  ('ORDER', 'ORDER_CONFIRMED',       'CANCELLED',             '{ADMIN,SYSTEM}',           'Cancelled by admin or all vendors rejected'),
  ('ORDER', 'VENDOR_PREPARING',      'READY_FOR_PICKUP',      '{SYSTEM}',                 'All active vendors are ready'),
  ('ORDER', 'VENDOR_PREPARING',      'RIDER_ASSIGNED',        '{SYSTEM,ADMIN}',           'Rider assigned while vendors prepare'),
  ('ORDER', 'VENDOR_PREPARING',      'CANCELLED',             '{ADMIN,SYSTEM}',           'Cancelled by admin'),
  ('ORDER', 'READY_FOR_PICKUP',      'RIDER_ASSIGNED',        '{SYSTEM,ADMIN}',           'Rider accepted the delivery'),
  ('ORDER', 'READY_FOR_PICKUP',      'CANCELLED',             '{ADMIN,SYSTEM}',           'Cancelled by admin'),
  ('ORDER', 'RIDER_ASSIGNED',        'RIDER_GOING_TO_VENDOR', '{RIDER,SYSTEM}',           'Rider set off to the first pickup'),
  ('ORDER', 'RIDER_ASSIGNED',        'READY_FOR_PICKUP',      '{SYSTEM,ADMIN}',           'Rider withdrew before pickup; awaiting a new rider'),
  ('ORDER', 'RIDER_ASSIGNED',        'VENDOR_PREPARING',      '{SYSTEM,ADMIN}',           'Rider withdrew while vendors still prepare'),
  ('ORDER', 'RIDER_ASSIGNED',        'CANCELLED',             '{ADMIN,SYSTEM}',           'Cancelled by admin'),
  ('ORDER', 'RIDER_ASSIGNED',        'ORDER_CONFIRMED',       '{SYSTEM,ADMIN}',           'Rider handed back; shops have accepted but not started'),
  ('ORDER', 'RIDER_GOING_TO_VENDOR', 'ORDER_CONFIRMED',       '{SYSTEM,ADMIN}',           'Rider handed back; shops have accepted but not started'),
  ('ORDER', 'RIDER_GOING_TO_VENDOR', 'VENDOR_PREPARING',      '{SYSTEM,ADMIN}',           'Rider handed back while shops prepare'),
  ('ORDER', 'RIDER_GOING_TO_VENDOR', 'PICKING_UP',            '{RIDER,SYSTEM}',           'Rider arrived at a shop'),
  ('ORDER', 'RIDER_GOING_TO_VENDOR', 'READY_FOR_PICKUP',      '{SYSTEM,ADMIN}',           'Rider withdrew before first pickup'),
  ('ORDER', 'RIDER_GOING_TO_VENDOR', 'CANCELLED',             '{ADMIN,SYSTEM}',           'Cancelled by admin'),
  ('ORDER', 'PICKING_UP',            'RIDER_GOING_TO_VENDOR', '{RIDER,SYSTEM}',           'Heading to the next shop'),
  ('ORDER', 'PICKING_UP',            'ALL_ITEMS_COLLECTED',   '{RIDER,SYSTEM}',           'Every shop''s items collected'),
  ('ORDER', 'ALL_ITEMS_COLLECTED',   'OUT_FOR_DELIVERY',      '{RIDER,SYSTEM}',           'Rider heading to the customer'),
  ('ORDER', 'OUT_FOR_DELIVERY',      'DELIVERED',             '{RIDER,ADMIN,SYSTEM}',     'Handed over (customer PIN confirmed)'),
  ('ORDER', 'OUT_FOR_DELIVERY',      'FAILED',                '{RIDER,ADMIN,SYSTEM}',     'Delivery could not be completed'),
  ('ORDER', 'DELIVERED',             'DISPUTED',              '{CUSTOMER,ADMIN}',         'Customer raised a dispute'),
  ('ORDER', 'DISPUTED',              'REFUNDED',              '{ADMIN}',                  'Dispute resolved with a refund'),
  ('ORDER', 'DISPUTED',              'DELIVERED',             '{ADMIN}',                  'Dispute resolved without a refund'),
  ('ORDER', 'CANCELLED',             'REFUNDED',              '{SYSTEM,ADMIN}',           'Payment returned after cancellation'),
  ('ORDER', 'FAILED',                'REFUNDED',              '{SYSTEM,ADMIN}',           'Payment returned after failure'),

  -- ---------------- Per-vendor part of an order ----------------
  ('ORDER_VENDOR', 'PENDING',          'ACCEPTED',         '{VENDOR}',                'Vendor accepted'),
  ('ORDER_VENDOR', 'PENDING',          'REJECTED',         '{VENDOR,SYSTEM}',         'Vendor rejected or acceptance timed out'),
  ('ORDER_VENDOR', 'PENDING',          'CANCELLED',        '{CUSTOMER,ADMIN,SYSTEM}', 'Cancelled before acceptance'),
  ('ORDER_VENDOR', 'ACCEPTED',         'REJECTED',         '{VENDOR,SYSTEM}',         'Accepted, then found it cannot be fulfilled'),
  ('ORDER_VENDOR', 'PREPARING',        'REJECTED',         '{VENDOR,SYSTEM}',         'Preparing, then found it cannot be fulfilled'),
  ('ORDER_VENDOR', 'ACCEPTED',         'PREPARING',        '{VENDOR}',                'Vendor started preparing'),
  ('ORDER_VENDOR', 'ACCEPTED',         'READY_FOR_PICKUP', '{VENDOR}',                'Ready immediately'),
  ('ORDER_VENDOR', 'ACCEPTED',         'CANCELLED',        '{ADMIN,SYSTEM}',          'Cancelled by admin'),
  ('ORDER_VENDOR', 'PREPARING',        'READY_FOR_PICKUP', '{VENDOR}',                'Packed and ready'),
  ('ORDER_VENDOR', 'PREPARING',        'CANCELLED',        '{ADMIN,SYSTEM}',          'Cancelled by admin'),
  ('ORDER_VENDOR', 'READY_FOR_PICKUP', 'PICKED_UP',        '{RIDER,SYSTEM}',          'Rider collected (pickup code confirmed)'),
  ('ORDER_VENDOR', 'READY_FOR_PICKUP', 'CANCELLED',        '{ADMIN,SYSTEM}',          'Cancelled by admin'),

  -- ---------------- Delivery ----------------
  ('DELIVERY', 'PENDING_ASSIGNMENT', 'OFFERED',            '{SYSTEM}',             'Offered to the best-ranked rider'),
  ('DELIVERY', 'PENDING_ASSIGNMENT', 'ASSIGNED',           '{ADMIN}',              'Assigned manually by admin'),
  ('DELIVERY', 'PENDING_ASSIGNMENT', 'CANCELLED',          '{ADMIN,SYSTEM}',       'Order cancelled'),
  ('DELIVERY', 'OFFERED',            'ASSIGNED',           '{RIDER,ADMIN}',        'Rider accepted'),
  ('DELIVERY', 'OFFERED',            'PENDING_ASSIGNMENT', '{RIDER,SYSTEM,ADMIN}', 'Offer declined or expired'),
  ('DELIVERY', 'OFFERED',            'CANCELLED',          '{ADMIN,SYSTEM}',       'Order cancelled'),
  ('DELIVERY', 'ASSIGNED',           'EN_ROUTE_TO_PICKUP', '{RIDER}',              'Rider set off'),
  ('DELIVERY', 'ASSIGNED',           'PENDING_ASSIGNMENT', '{RIDER,ADMIN,SYSTEM}', 'Rider withdrew or was reassigned'),
  ('DELIVERY', 'ASSIGNED',           'CANCELLED',          '{ADMIN,SYSTEM}',       'Order cancelled'),
  ('DELIVERY', 'EN_ROUTE_TO_PICKUP', 'PICKING_UP',         '{RIDER}',              'Arrived at a shop'),
  ('DELIVERY', 'EN_ROUTE_TO_PICKUP', 'PENDING_ASSIGNMENT', '{RIDER,ADMIN,SYSTEM}', 'Rider withdrew or was reassigned'),
  ('DELIVERY', 'EN_ROUTE_TO_PICKUP', 'CANCELLED',          '{ADMIN,SYSTEM}',       'Order cancelled'),
  ('DELIVERY', 'PICKING_UP',         'EN_ROUTE_TO_PICKUP', '{RIDER}',              'Heading to the next shop'),
  ('DELIVERY', 'PICKING_UP',         'ALL_COLLECTED',      '{RIDER,SYSTEM}',       'All pickups complete'),
  ('DELIVERY', 'PICKING_UP',         'PENDING_ASSIGNMENT', '{ADMIN,SYSTEM}',       'Reassigned by admin mid-pickup'),
  ('DELIVERY', 'ALL_COLLECTED',      'OUT_FOR_DELIVERY',   '{RIDER,SYSTEM}',       'Heading to the customer'),
  ('DELIVERY', 'OUT_FOR_DELIVERY',   'DELIVERED',          '{RIDER,ADMIN}',        'Delivered'),
  ('DELIVERY', 'OUT_FOR_DELIVERY',   'FAILED',             '{RIDER,ADMIN}',        'Delivery failed')
) AS v (scope, from_status, to_status, actors, description)
ON CONFLICT (scope, from_status, to_status) DO NOTHING;
