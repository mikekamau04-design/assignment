'use strict';

/**
 * Staff roles. CUSTOMER, VENDOR and RIDER are the three app roles; every other
 * role (ADMIN, SUPER_ADMIN and any custom role a Super Admin creates, such as
 * FINANCE_ADMIN) is a dashboard role. What a staff member may DO is decided by
 * permissions, never by the role's name.
 */

const APP_ROLES = Object.freeze(['CUSTOMER', 'VENDOR', 'RIDER']);

const isStaffRole = (code) => !APP_ROLES.includes(code);
const isStaff = (roles) => roles.some(isStaffRole);

/** The label recorded in the audit log for a staff member. */
function staffLabel(roles) {
  if (roles.includes('SUPER_ADMIN')) return 'SUPER_ADMIN';
  if (roles.includes('ADMIN')) return 'ADMIN';
  return roles.find(isStaffRole) || roles[0] || 'UNKNOWN';
}

module.exports = { APP_ROLES, isStaffRole, isStaff, staffLabel };
