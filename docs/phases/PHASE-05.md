# PHASE 5 — Vendor System (backend)

| | |
|---|---|
| **Current phase** | 5 of 18 |
| **Goal** | Vendors register with ID documents; admins review and approve them; vendors run their shop (open/closed, hours, logo, banner, theme); a shop's location only moves with admin approval. |
| **Database changes** | None. The Phase 2 schema already had vendors, shops, documents, themes and relocation requests. |
| **API changes** | See the table below. |
| **Flutter changes** | None yet. These are the endpoints for the vendor app's registration, dashboard, shop profile and theme screens. |
| **New dependencies** | `multer` (multipart uploads), `sharp` (image re-encoding) |

## Endpoints

| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/auth/register/vendor` | public (multipart) | Owner details, National ID number + photos (front, back), optional business permit and logo, shop name, category, GPS location |
| GET | `/vendors/shop-name-availability?name=` | public | Live "is this name free?" check for the form |
| GET | `/vendors/me` | vendor | Status (pending/active/rejected/suspended), shop, hours, documents |
| PATCH | `/vendors/me/shop` | vendor | Name, description, phone, category. Location only before approval |
| POST | `/vendors/me/shop/status` | vendor (approved) | **OPEN / CLOSED** button |
| PUT | `/vendors/me/shop/hours` | vendor | Weekly schedule (Nairobi time; overnight hours allowed) |
| POST | `/vendors/me/shop/logo` · `/banner` | vendor (multipart) | Shop images |
| POST | `/vendors/me/shop/location-change-requests` | vendor | Ask to move the shop after approval |
| POST | `/vendors/me/documents` | vendor (multipart) | Re-upload documents; a rejected application returns to review |
| GET · PUT · DELETE | `/vendors/me/theme` | vendor | Current theme + presets + policy / save / reset to default |
| POST | `/vendors/me/theme/preview` | vendor | Contrast report and suggested fixes, without saving |
| GET | `/admin/vendors?status=&q=&countyId=&page=` | `vendors.view` | Applications and vendors |
| GET | `/admin/vendors/:id` | `vendors.approve` | Full application, including the decrypted ID number (**each view is audited**) |
| GET | `/admin/vendors/:id/documents/:docId/file` | `vendors.approve` | View an ID scan (**audited**, never cached) |
| POST | `/admin/vendors/:id/approve` · `/reject` | `vendors.approve` | Decision (a reason is required to reject). Vendor gets an email and a notification |
| POST | `/admin/vendors/:id/suspend` · `/reactivate` | `users.suspend` | Reason required, optional expiry |
| GET · POST | `/admin/shop-location-requests[/:id/decide]` | `vendors.edit` | Review relocations (shows how far the shop moves) |

## Security and privacy

- **Uploads:**
  - Files are identified by their contents (magic bytes), never by the file name or client MIME type.
  - Limits are 5 MB per file and a fixed set of fields.
  - Images are **re-encoded to WebP**, which strips EXIF, so phone GPS positions don't leak.
  - Oversized "decompression bomb" images are refused.
  - PDFs with JavaScript, auto-actions or embedded files are rejected and logged as `SUSPICIOUS_UPLOAD` in the Security Center.
- **Storage:**
  - ID documents go to **private** storage and have no public URL. They are streamed only to admins with `vendors.approve`, and every viewing is audited.
  - Logos and banners go to **public** storage, served at `/media` with `Content-Security-Policy: default-src 'none'`.
  - Uploaded files are deleted again if registration fails, so nothing is orphaned.
- **National ID:**
  - Stored AES-256-GCM encrypted.
  - Uniqueness is checked with a keyed hash (a "blind index"), so no decryption is needed.
  - One ID per person across vendors and riders.
- **Shop names** are unique regardless of letter case or extra spaces (`Mama  Mboga ` = `mama mboga`).
- **Location lock:** approval locks the registered location. Later moves need an admin-approved request, audited with the old and new positions.
- **Themes:**
  - A theme is only six `#RRGGBB` colours: no CSS, HTML, scripts or URLs are accepted.
  - The WCAG 2.1 checks are text ≥ 4.5:1 on the background and cards, button labels ≥ 4.5:1 (black/white chosen automatically), and the primary colour ≥ 3:1.
  - Failing themes are refused with suggested readable colours that keep the vendor's hue.
  - The `themes.policy` setting (Super Admin) can disable custom colours or background changes.
- **Audit:** approve, reject, suspend, reactivate, relocation decisions, ID views and document views all record which admin did it, when, from where, and the before/after values.

## Known limits (planned)

- **Object storage (S3/R2)** arrives with deployment in Phase 18. Until then production refuses to start with local storage (a deliberate safety check).
- **An existing customer becoming a vendor** (one person, two roles, analysis C10) needs a signed-in "apply" flow. For now vendors register with a separate email.
- **Super Admin theme tools** (view all themes, disable an inappropriate one, edit presets) are part of Phase 14. The database fields already exist.
- **Push notifications:** admins and vendors get in-app notifications now; phone push arrives in Phase 15.

## Tests

`tests/vendor.test.js` has **25 tests**. They cover registration with real generated images, forged and oversized files, a PDF with a script, EXIF stripping, private documents not being reachable, the name and ID uniqueness rules, the full approve / open / relocate / suspend / reactivate / reject / resubmit cycle with audit checks, and theme contrast and injection attempts.

The full suite has **129 tests, all passing**.
