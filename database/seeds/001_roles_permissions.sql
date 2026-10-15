-- =============================================================================
-- Seed 001  Roles and the permission catalogue (idempotent)
-- =============================================================================
-- Code checks PERMISSIONS, never role names, so a Super Admin can build custom
-- admin roles (e.g. "Finance Admin") from the dashboard later.

INSERT INTO roles (code, name, description, is_system) VALUES
  ('CUSTOMER',    'Customer',    'Shops from vendors within their service radius', true),
  ('VENDOR',      'Vendor',      'Runs a shop and sells products',                 true),
  ('RIDER',       'Rider',       'Collects and delivers orders',                   true),
  ('ADMIN',       'Admin',       'Operates and moderates the platform',            true),
  ('SUPER_ADMIN', 'Super Admin', 'Full control of the platform',                   true)
ON CONFLICT (code) DO UPDATE
  SET name = EXCLUDED.name, description = EXCLUDED.description, is_system = true;

INSERT INTO permissions (code, area, description) VALUES
  -- Dashboard and people
  ('dashboard.view',              'Dashboard',       'View the admin dashboard summary'),
  ('users.view',                  'Users',           'View and search user accounts'),
  ('users.edit',                  'Users',           'Edit permitted user information'),
  ('users.suspend',               'Users',           'Suspend and reactivate accounts'),
  ('vendors.view',                'Vendors',         'View vendors, their products, orders and transactions'),
  ('vendors.approve',             'Vendors',         'Approve or reject vendor registrations and documents'),
  ('vendors.edit',                'Vendors',         'Edit vendor and shop information, approve shop relocations'),
  ('riders.view',                 'Riders',          'View riders, status and delivery history'),
  ('riders.approve',              'Riders',          'Approve or reject rider registrations and documents'),
  ('riders.track',                'Riders',          'See live rider locations'),
  -- Catalogue
  ('products.view',               'Products',        'View all products'),
  ('products.moderate',           'Products',        'Approve, edit, suspend or deactivate products'),
  ('categories.manage',           'Categories',      'Create, edit and disable categories and subcategories'),
  -- Orders and deliveries
  ('orders.view',                 'Orders',          'View and track orders'),
  ('orders.manage',               'Orders',          'Cancel orders and resolve order issues'),
  ('orders.monitor',              'Orders',          'Receive live order and delivery events'),
  ('deliveries.reassign',         'Deliveries',      'Assign or reassign riders'),
  ('disputes.manage',             'Orders',          'Investigate and resolve disputes'),
  -- Money
  ('transactions.view',           'Finance',         'View payments, transactions and ledger'),
  ('refunds.issue',               'Finance',         'Issue refunds'),
  ('withdrawals.approve',         'Finance',         'Approve vendor and rider withdrawals'),
  ('reports.export',              'Reports',         'Export reports'),
  -- Content
  ('ads.manage',                  'Advertisements',  'Create, edit, schedule and target advertisements'),
  ('reviews.moderate',            'Reviews',         'Hide or restore reviews'),
  ('support.manage',              'Support',         'Read and answer support conversations'),
  ('promotions.manage',           'Marketing',       'Create and stop AfriCart promo codes; see every shop''s codes'),
  -- Governance
  ('audit.view',                  'Audit',           'View the admin audit log'),
  ('security.view',               'Security',        'View the Security Center'),
  ('security.manage',             'Security',        'Triage and resolve security events'),
  ('security.block_ip',           'Security',        'Temporarily block, unblock and allowlist IP addresses'),
  ('security.block_ip_permanent', 'Security',        'Permanently block IP addresses'),
  ('security.shield',             'Security',        'Fix the attack shield level (or return it to automatic)'),
  ('security.audit',              'Security',        'Investigate the full security audit trail'),
  -- Super Admin only
  ('settings.view',               'Platform',        'View platform settings'),
  ('settings.edit',               'Platform',        'Change platform settings'),
  ('commissions.edit',            'Platform',        'Change commission rates and fees'),
  ('finance.view',                'Finance',         'View financial transactions, analytics and pricing rules'),
  ('finance.correct',             'Finance',         'Request transaction corrections and wallet adjustments'),
  ('finance.approve',             'Finance',         'Approve or reject corrections and adjustments requested by another admin'),
  ('finance.audit',               'Finance',         'View and export the financial audit history'),
  ('admins.manage',               'Platform',        'Create, edit and deactivate admin accounts'),
  ('roles.manage',                'Platform',        'Manage roles and permissions'),
  ('locations.manage',            'Platform',        'Manage counties and sub-counties'),
  ('themes.manage',               'Platform',        'Manage theme presets, policy and vendor themes'),
  ('analytics.view',              'Intelligence',    'View Data & Intelligence analytics'),
  ('warehouse.manage',            'Intelligence',    'Run and monitor data-warehouse loads')
ON CONFLICT (code) DO UPDATE SET area = EXCLUDED.area, description = EXCLUDED.description;

-- Super Admin always holds every permission (including ones added in later releases).
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r CROSS JOIN permissions p
WHERE r.code = 'SUPER_ADMIN'
ON CONFLICT DO NOTHING;

-- Admin gets the operational set, only on first seed, so later changes made by a
-- Super Admin in the dashboard are never overwritten by re-running seeds.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code = ANY (ARRAY[
  'dashboard.view', 'users.view', 'users.edit', 'users.suspend',
  'vendors.view', 'vendors.approve', 'vendors.edit',
  'riders.view', 'riders.approve', 'riders.track',
  'products.view', 'products.moderate', 'categories.manage',
  'orders.view', 'orders.manage', 'orders.monitor', 'deliveries.reassign', 'disputes.manage',
  'transactions.view', 'refunds.issue', 'withdrawals.approve', 'reports.export',
  'ads.manage', 'reviews.moderate', 'support.manage', 'promotions.manage', 'audit.view',
  'security.view', 'security.manage', 'security.block_ip', 'settings.view'])
WHERE r.code = 'ADMIN'
  AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id)
ON CONFLICT DO NOTHING;
