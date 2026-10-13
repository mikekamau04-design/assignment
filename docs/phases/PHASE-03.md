# PHASE 3 — Backend Authentication and Roles

| | |
|---|---|
| **Current phase** | 3 of 18 |
| **Goal** | Secure accounts: customer registration, sign-in for all four apps, rotating sessions, email and phone verification, password reset/change, lockout, role- and permission-based access, and the first Super Admin. |
| **Database changes** | None (tables were created in Phase 2). |
| **API changes** | `/api/v1/auth/*` and `/api/v1/locations/counties[/:id/sub-counties]` |
| **Flutter changes** | None yet. The Flutter login and registration screens use these endpoints from Phase 4. |

## Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/auth/register/customer` | public | Create a customer account; emails a 6-digit code |
| POST | `/auth/login` | public | `{ identifier (email or phone), password, app }` |
| POST | `/auth/refresh` | public | Rotate the refresh token |
| POST | `/auth/password/forgot` · `/auth/password/reset` | public | Reset by emailed code |
| GET | `/auth/me` | signed in | Profile, roles, active suspensions (and permissions for admins) |
| POST | `/auth/logout` · `/auth/logout-all` | signed in | End this / every session |
| GET · DELETE | `/auth/sessions[/:id]` | signed in | See and end devices |
| POST | `/auth/email/send-code` · `/auth/email/verify` | signed in | Email verification |
| POST | `/auth/phone/send-code` · `/auth/phone/verify` | signed in | SMS verification |
| POST | `/auth/password/change` | signed in | Change password (other devices are signed out) |
| GET | `/locations/counties` · `/locations/counties/:id/sub-counties` | public | Kenya → County → Sub-county pickers |

Vendor and rider registration endpoints come in Phases 5 and 6, since they need document uploads.

## Security design

- **Passwords:** Argon2id (OWASP parameters), plus a common-password deny-list. Response timing is the same whether or not an account exists.
- **Access token:** a 15-minute JWT. **Every request also re-checks the session and account in the database**, so sign-out, suspension, password reset and role removal take effect immediately.
- **Refresh token:** 256-bit random, stored only as SHA-256, and rotated on every use. Presenting an old token revokes the whole session chain and raises a HIGH security event.
- **Codes:** 6-digit, HMAC-hashed, time-limited (a setting), limited attempts, at most one per minute and five per hour.
- **Lockout:** 5 wrong passwords lock the account for 15 minutes (both are settings), and a Security Center event is recorded.
- **App gates:** a customer account cannot sign in to the vendor, rider or admin apps.
- **RBAC:** admin endpoints check permissions live from the database (`requirePermission('vendors.approve')`). Super Admin-only permissions (settings, commissions, admins, roles, analytics) are not granted to Admin.
- **Suspensions:** account-level suspension blocks sign-in. Role-level suspension (e.g. vendor only) blocks that role's restricted actions via `requireNotSuspended('VENDOR')`.
- **Audit:** admin sign-ins and Super Admin creation are written to the hash-chained audit log. Failed and successful sign-ins are written to `login_attempts`.
- **Rate limits:** per-network limits on login, registration, codes and refresh, set generously because Kenyan mobile carriers put many users behind one IP.

## How to test

```powershell
cd backend
npm test                     # 74 tests (Phases 1-3)
npm run dev:db               # terminal 1
npm run dev                  # terminal 2 - then use backend/requests/auth.http
npm run seed:super-admin     # create your first Super Admin (interactive)
```

With `EMAIL_PROVIDER=log` and `SMS_PROVIDER=log` (the development defaults), verification codes appear in the API terminal instead of being sent.

## Expected result

All tests pass. Registering prints a code in the API log. Verifying with that code sets `emailVerified: true`. Logging in with the phone number in `07…` format works.
