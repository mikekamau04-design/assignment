# PHASE 1 — Project Architecture and Setup

| | |
|---|---|
| **Current phase** | 1 of 18 |
| **Goal** | A professional repository skeleton; a running, tested backend foundation (config validation, logging, security headers, CORS, rate limiting, consistent error envelope, DB pool, health checks); an admin dashboard shell that proves web → API → database connectivity; and the full plan (analysis, architecture, database, API, deployment, setup guide). |
| **Database changes** | None yet. Phase 1 only connects and checks the extensions required by Phase 2 (`npm run db:check`). |
| **API changes** | `GET /api/v1/health` (liveness), `GET /api/v1/health/ready` (readiness), and the standard error envelope for all unknown routes and errors. |
| **Flutter changes** | None. The apps are created in setup Step 6 once Flutter is installed, and built from Phase 3/4. |

## Files created

```text
africart/
├── README.md  .gitignore  .gitattributes  .editorconfig
├── .vscode/extensions.json, settings.json
├── docs/00-specification-analysis.md … 05-vscode-setup-guide.md, phases/PHASE-01.md
├── database/README.md  (+ empty migrations/ seeds/ schema/ warehouse/)
├── admin/admin_dashboard/            React + Vite + TS shell with a System Status page
└── backend/
    ├── package.json  .env.example  jest.config.js  eslint.config.js  .prettierrc.json
    ├── requests/health.http          REST Client requests
    ├── scripts/db-check.js           connectivity + extension checker
    ├── src/server.js                 HTTP server, graceful shutdown
    ├── src/app.js                    Express app factory
    ├── src/config/index.js           env validation (Zod), production safety checks
    ├── src/config/database.js        pg pool, query(), withTransaction()
    ├── src/utils/{logger,AppError,errorCodes,response}.js
    ├── src/middleware/{requestLogger,rateLimiter,notFound,errorHandler}.js
    ├── src/{routes,controllers,services}/health.*
    └── tests/{setup-env,health.test,errorHandler.test}.js
```

## How to test

```powershell
cd backend
npm install
npm test            # automated tests (no database needed)
npm run lint        # code-quality check
npm run db:check    # needs PostgreSQL running + .env configured (setup guide Step 8-9)
npm run dev         # start the API
```
Then, in a second terminal:
```powershell
Invoke-RestMethod http://localhost:4000/api/v1/health/ready
cd ..\admin\admin_dashboard; npm install; npm run dev   # open http://localhost:5173
```

## Expected result

- `npm test`: all tests pass.
- `npm run lint`: no errors.
- `/api/v1/health` returns `{ success: true, data: { status: "ok", … } }`.
- `/api/v1/health/ready` returns `status: ready` when PostgreSQL is running, and HTTP 503 `DATABASE_UNAVAILABLE` when it is stopped.
- The dashboard's System Status page shows **API: Online** and **Database: Up**.
