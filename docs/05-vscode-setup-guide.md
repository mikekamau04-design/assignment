# 05 — VS Code Setup and Startup Guide (Windows)

This guide takes you from a blank machine to a running AfriCart backend, database, dashboard and Flutter app. Do the steps **in order**. Each step ends with a **✅ Check**, and you should not move on until that check passes.

> **Commands.** Commands are for **PowerShell** (VS Code's default terminal on Windows). Open a terminal in VS Code with **Ctrl + `** (backtick).
> **Your machine (checked 28 Sep 2026):** Node 24, npm 11, Git 2.55 and VS Code are already installed. PostgreSQL 18 is installed, but the service is stopped and `psql` is not on your PATH. Flutter, Android Studio and PostGIS still need installing.

---

## STEP 1 — Install required software

| Software | Needed for | Status on your PC |
|---|---|---|
| VS Code | Editing everything | ✔ installed |
| Git | Version control; Flutter also needs it | ✔ installed |
| Node.js (LTS, 22 or 24) | Backend API and admin dashboard | ✔ v24 |
| PostgreSQL 18 | Database | ✔ installed; PATH and service need fixing (Step 8) |
| **PostGIS** (PostgreSQL extension) | Distance/radius and map queries | ✘ install in Step 8 |
| **Flutter SDK** (includes Dart) | Mobile apps | ✘ install below |
| **Android Studio** (Android SDK, Emulator) | Building and running Android apps | ✘ install below |
| Redis | Real-time and rate limits at scale | Not needed until Phase 15 |
| Mailpit | Catching test emails locally | Not needed until Phase 3 |
| ngrok | Receiving M-Pesa sandbox callbacks | Not needed until Phase 10 |

> **About iOS.** Flutter code runs on iOS, but **building and publishing iOS apps requires a Mac with Xcode** (or a cloud Mac service such as Codemagic). On Windows you develop and test on Android. Everything you write will also work on iOS.

### 1a. Flutter SDK
1. Go to <https://docs.flutter.dev/get-started/install/windows/mobile> and download the latest **stable** Flutter SDK zip.
2. Create the folder `C:\src` and extract the zip there, so that you have `C:\src\flutter\bin\flutter.bat`.
   *Do not put Flutter in `C:\Program Files` (it needs write access) or in a path containing spaces.*
3. Add Flutter to your PATH:
   - Press **Start**, type **"environment variables"**, and open **"Edit environment variables for your account"**.
   - Select **Path** → **Edit** → **New** → type `C:\src\flutter\bin` → **OK** → **OK**.
4. Enable **Developer Mode**. Flutter plugins need it on Windows:
   ```powershell
   start ms-settings:developers
   ```
   Turn **Developer Mode** on.
5. **Close and reopen VS Code** so it picks up the new PATH.

### 1b. Android Studio + Android SDK + Emulator
1. Download from <https://developer.android.com/studio> and install with default options.
2. Open Android Studio → **More Actions → SDK Manager**:
   - **SDK Platforms** tab: tick the latest Android version.
   - **SDK Tools** tab: tick **Android SDK Build-Tools**, **Android SDK Command-line Tools (latest)**, **Android Emulator** and **Android SDK Platform-Tools** → **Apply**.
3. **More Actions → Virtual Device Manager → Create device** → pick **Pixel 8** → choose the latest system image (download it) → **Finish**.
4. Accept the Android licences in a new terminal:
   ```powershell
   flutter doctor --android-licenses
   ```
   Type `y` for each prompt.

✅ **Check:** `flutter --version` prints a version, and Android Studio's Device Manager lists your Pixel device.

---

## STEP 2 — VS Code extensions

The repository contains `.vscode/extensions.json`. When you open the project, VS Code shows **"Do you want to install the recommended extensions?"** Click **Install All**. You can also install them one by one from the Extensions panel (**Ctrl+Shift+X**):

| Extension (ID) | What it does for this project |
|---|---|
| **Flutter** (`Dart-Code.flutter`) | Create and run Flutter apps, hot reload, choose device. |
| **Dart** (`Dart-Code.dart-code`) | Dart language support, formatting, debugging. Installed automatically with Flutter. |
| **ESLint** (`dbaeumer.vscode-eslint`) | Underlines JavaScript mistakes in the backend as you type. |
| **Prettier** (`esbenp.prettier-vscode`) | Formats JS/TS/JSON/Markdown automatically on save. |
| **GitLens** (`eamodio.gitlens`) | Shows who changed each line and when, and a better history view. |
| **REST Client** (`humao.rest-client`) | Sends API requests from `.http` files (used in Step 11). |
| **PostgreSQL** (`ms-ossdata.vscode-pgsql`) | Microsoft's PostgreSQL extension: connect, browse tables, run SQL inside VS Code. |
| **YAML** (`redhat.vscode-yaml`) | Validates `pubspec.yaml`, OpenAPI and CI files. |
| **Error Lens** (`usernamehw.errorlens`) | Shows errors inline on the line where they happen. |
| **EditorConfig** (`EditorConfig.EditorConfig`) | Applies the project's indentation and line-ending rules. |
| **Markdown Preview Mermaid** (`bierner.markdown-mermaid`) | Renders the diagrams in `docs/` when you press **Ctrl+Shift+V** on a `.md` file. |
| **DotENV** (`mikestead.dotenv`) | Syntax highlighting for `.env` files. |

---

## STEP 3 — Check the installation

Run each command in a **new** terminal:

```powershell
flutter doctor
flutter --version
dart --version
node --version
npm --version
git --version
psql --version
```

What success looks like:

| Command | Good output (versions may be newer) |
|---|---|
| `flutter doctor` | `[√] Flutter`, `[√] Android toolchain`, `[√] Android Studio`, `[√] VS Code`, `[√] Connected device` (when an emulator is running). **`[X] Visual Studio`** (for Windows desktop apps) and **`[X] Chrome`** are fine to ignore: we don't build desktop apps. |
| `flutter --version` | `Flutter 3.x.x • channel stable` |
| `dart --version` | `Dart SDK version: 3.x.x` |
| `node --version` | `v24.x.x` (anything v22+ works) |
| `npm --version` | `11.x.x` |
| `git --version` | `git version 2.x` |
| `psql --version` | `psql (PostgreSQL) 18.x`. If you see *"not recognized"*, do Step 8a first. |

---

## STEP 4 — Create the project

**This is already done.** The project lives at:

```text
C:\Users\mikek\Documents\PROGRAMS\africart
```

If you ever need to recreate the skeleton on another machine:

```powershell
mkdir africart
cd africart
git init -b main
mkdir backend, admin, database, docs, mobile
mkdir database\migrations, database\seeds, database\schema, database\warehouse
mkdir mobile\packages
```

> **Important (Git).** Your home folder `C:\Users\mikek` is itself a Git repository, which is almost certainly accidental. AfriCart now has its **own** repository (`africart\.git`), so it is safe. You may want to remove the home-folder repository later. Ask before doing this if unsure.

---

## STEP 5 — Open in VS Code

```powershell
cd C:\Users\mikek\Documents\PROGRAMS\africart
code .
```

The Explorer (left panel) should show:

```text
AfriCart
├── .vscode/        editor settings + recommended extensions
├── admin/          web dashboard (admin_dashboard)
├── backend/        Node.js API
├── database/       migrations, seeds, schema
├── docs/           these guides
├── mobile/         Flutter apps (created in Step 6)
├── .editorconfig  .gitattributes  .gitignore
└── README.md
```

---

## STEP 6 — Create the Flutter applications

Run these in the VS Code terminal, starting from the project root (`africart`):

```powershell
cd mobile

# Shared code used by all three apps (API client, models, widgets)
flutter create --template=package packages/africart_core

# The three apps. --org sets the unique app ID (com.africart.customer, ...)
flutter create --org com.africart --project-name africart_customer --platforms android,ios customer_app
flutter create --org com.africart --project-name africart_vendor   --platforms android,ios vendor_app
flutter create --org com.africart --project-name africart_rider    --platforms android,ios rider_app

cd ..
```

> The `com.africart` app IDs are permanent once published to the stores. If you own a domain (e.g. `africart.co.ke`), use the reverse form `ke.co.africart` instead **before** publishing.

To run an app (start the emulator first: Android Studio → Device Manager → ▶):

```powershell
cd mobile\customer_app
flutter run
```

You should see Flutter's demo counter app on the emulator. We replace it with the real apps in Phase 4 (customer), Phase 5 (vendor) and Phase 6 (rider).

---

## STEP 7 — Create the backend

**This is already done** in Phase 1. For reference, this is how it was built:

```powershell
cd backend
npm init -y
npm install express helmet cors compression pg pino pino-http dotenv zod express-rate-limit
npm install -D jest supertest eslint @eslint/js globals prettier eslint-config-prettier pino-pretty
```

On a fresh clone, all you need is:

```powershell
cd backend
npm install
```

| Package | Why we need it |
|---|---|
| `express` | Web framework that receives HTTP requests and routes them. |
| `pg` | Official PostgreSQL driver, with connection pooling and parameterised queries (prevents SQL injection). |
| `helmet` | Sets secure HTTP headers (HSTS, no-sniff, frame protection…). |
| `cors` | Decides which websites (our dashboard) may call the API from a browser. |
| `compression` | Gzips responses, saving mobile data. |
| `express-rate-limit` | Limits requests per IP (brute-force and abuse protection). |
| `zod` | Validates environment variables and request bodies. |
| `dotenv` | Loads `.env` into `process.env` during development. |
| `pino`, `pino-http` | Fast structured logging, with passwords/tokens redacted. |
| `jest`, `supertest` | Automated tests that call the API in-process. |
| `eslint`, `prettier` | Code-quality checks and consistent formatting. |
| `pino-pretty` | Human-readable coloured logs in development only. |

Later phases add `argon2` and `jsonwebtoken` (Phase 3), `multer` and `@aws-sdk/client-s3` (Phase 5), `socket.io` and `ioredis` (Phase 15), `bullmq` (Phase 10), and others. Each is explained when it is added.

---

## STEP 8 — Create the database

> **Not installed PostgreSQL yet?** You can still run everything. `cd backend` then `npm run dev:db` starts an embedded PostgreSQL 18 + PostGIS on port 5433. It stores data in `backend/.devdb/`, and migrates and seeds itself. **Stop it with Ctrl+C in its terminal, or `npm run dev:db:stop` from another one. Never just close or kill it**, because that can damage its data folder (if it then fails with "Aborted", rename `backend/.devdb` and start again). `backend/.env` points at it by default. Install the real server (below) before going to production or testing performance, then change `DATABASE_URL` and `DB_POOL_MAX` in `backend/.env` as the comments there explain.

### 8a. Put `psql` on your PATH
Add `C:\Program Files\PostgreSQL\18\bin` to your **Path**, the same way as in Step 1a. Then open a **new** terminal:
```powershell
psql --version
```

### 8b. Start PostgreSQL
Your PostgreSQL service is currently **stopped**. Start it with either method:
- Press **Start** → type **services** → open **Services** → find **postgresql-x64-18** → right-click → **Start**. Also set **Startup type = Automatic** so it starts with Windows.
- Or, in a PowerShell window opened **as Administrator**:
  ```powershell
  Start-Service postgresql-x64-18
  Set-Service postgresql-x64-18 -StartupType Automatic
  ```

### 8c. Install PostGIS
1. Press **Start** → open **Application Stack Builder** (installed with PostgreSQL).
2. Choose **PostgreSQL 18 on port 5432** → **Next**.
3. Expand **Spatial Extensions** → tick **PostGIS 3.x Bundle for PostgreSQL 18** → **Next** → finish the installer with defaults. Say **No** if it offers to create a sample spatial database.

### 8d. Create the database user and databases
Open a terminal and connect as the `postgres` superuser. Use the password you chose when installing PostgreSQL:

```powershell
psql -U postgres
```

At the `postgres=#` prompt, paste the following. **Replace `choose-a-strong-password`** with your own password. Write it down, because you need it in Step 9.

```sql
-- Application login (not a superuser: least privilege)
CREATE ROLE africart_app WITH LOGIN PASSWORD 'choose-a-strong-password';

-- Development and test databases
CREATE DATABASE africart_dev  OWNER africart_app;
CREATE DATABASE africart_test OWNER africart_app;

-- Extensions (PostGIS needs a superuser to install, so we do it here once)
\c africart_dev
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

\c africart_test
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

\q
```

> **Using pgAdmin instead?** Open **pgAdmin 4** → expand **Servers → PostgreSQL 18** (enter the postgres password) → **Tools → Query Tool** and run the same SQL. Replace the `\c` lines by opening a Query Tool on each database.

### 8e. Configure the backend connection
Done in Step 9 (`DATABASE_URL`).

### 8f. Migrations and seed data
These are built in **Phase 2**. The commands will be:
```powershell
cd backend
npm run db:migrate      # creates all tables
npm run db:seed         # roles, counties, sub-counties, categories, settings
npm run seed:super-admin
```

### 8g. Verify
Now (Phase 1):
```powershell
cd backend
npm run db:check
```
Expected output:
```text
✔ Connected to database "africart_dev" as "africart_app" (PostgreSQL 18.x)

Extensions required from Phase 2:
  postgis   ✔ installed (3.x.x)
  pgcrypto  ✔ installed (1.3)
  citext    ✔ installed (1.x)
  pg_trgm   ✔ installed (1.x)

Database is ready for Phase 2.
```
After Phase 2, list the tables with `psql -U africart_app -d africart_dev -c "\dt"`.

---

## STEP 9 — Environment variables

`.env` files hold settings that differ per machine and **secrets that must never be committed**. `.gitignore` already blocks them.

```powershell
cd backend
Copy-Item .env.example .env
Copy-Item .env.example .env.test
```

Edit **`backend/.env`** (development):

| Variable | Set it to | Purpose |
|---|---|---|
| `NODE_ENV` | `development` | Enables pretty logs and dev behaviour. |
| `PORT` | `4000` | Port the API listens on. |
| `LOG_LEVEL` | `debug` | How much is logged. |
| `DATABASE_URL` | `postgres://africart_app:YOUR_PASSWORD@localhost:5432/africart_dev` | How the API finds the database. |
| `DB_SSL` | `false` | Local Postgres has no TLS. **Must be `true` in production.** |
| `CORS_ORIGINS` | `http://localhost:5173` | The dashboard's address during development. |
| `TRUST_PROXY` | `0` | No proxy locally. |
| `RATE_LIMIT_*` | leave defaults | Per-IP request limit. |

Edit **`backend/.env.test`** (automated tests use a **separate** database so tests never delete your dev data):

```ini
NODE_ENV=test
LOG_LEVEL=silent
DATABASE_URL=postgres://africart_app:YOUR_PASSWORD@localhost:5432/africart_test
CORS_ORIGINS=http://localhost:5173
```

The remaining variables in `.env.example` (JWT, email, SMS, M-Pesa, maps, Firebase, S3) are **left empty until the phase that uses them**. Each phase explains how to get the real value, e.g. creating a Daraja sandbox app in Phase 10.

**If a password contains special characters** (`@ : / # ?`), URL-encode it inside `DATABASE_URL`: `@` → `%40`, `#` → `%23`, `:` → `%3A`, `/` → `%2F`.

---

## STEP 10 — Run the complete system

Use a separate VS Code terminal for each service. Click **+** in the terminal panel, and rename each terminal by right-clicking its tab.

| Terminal | Service | Commands | Available from |
|---|---|---|---|
| — | PostgreSQL | Runs as a Windows service (Step 8b). Nothing to type. | now |
| 1 · `api` | Backend | `cd backend` → `npm run dev` | now |
| 2 · `admin` | Admin dashboard | `cd admin\admin_dashboard` → `npm install` (first time) → `npm run dev` → open <http://localhost:5173> | now |
| 3 · `customer` | Customer app | `cd mobile\customer_app` → `flutter run` | after Step 6 |
| 4 · `vendor` | Vendor app | `cd mobile\vendor_app` → `flutter run` | after Step 6 |
| 5 · `rider` | Rider app | `cd mobile\rider_app` → `flutter run` | after Step 6 |

Running three Flutter apps at once needs three devices (e.g. two emulators and a phone). Usually you run the one you are working on. With several devices connected, pick one with `flutter run -d <device-id>`.

`npm run dev` restarts the API automatically when you save a backend file. In Flutter, press **r** in its terminal for hot reload and **R** for a full restart.

---

## STEP 11 — Test the connection

### 11a. Backend → PostgreSQL (now)
With terminal 1 running `npm run dev`, open `backend/requests/health.http` in VS Code and click **Send Request** above each request (REST Client extension), or use PowerShell:

```powershell
Invoke-RestMethod http://localhost:4000/api/v1/health
Invoke-RestMethod http://localhost:4000/api/v1/health/ready
```

Expected results:
- `/health` returns `success: true`, `status: ok`.
- `/health/ready` returns `status: ready` and `checks.database.status: up`, with your PostgreSQL and PostGIS versions.
- If PostgreSQL is stopped, `/health/ready` returns **HTTP 503** with `errorCode: DATABASE_UNAVAILABLE`. That is the correct behaviour.

### 11b. Dashboard → Backend → PostgreSQL (now)
Open <http://localhost:5173>. The **System Status** page shows green cards for **API** and **Database**.

### 11c. Flutter → Backend → PostgreSQL
Completed as part of **Phase 3/4**, when `africart_core` gets its API client. The customer app's splash screen calls `/health/ready` before showing login.

### 11d. Registration, login and JWT
Built in **Phase 3** (authentication). The Phase 3 test checklist covers: register → verify email → login → call `/auth/me` with the token → refresh token → logout. **We do not start Phase 4 until those pass.**

---

## STEP 12 — Android Emulator or physical phone

### Emulator
1. Android Studio → **Device Manager** → ▶ next to your Pixel device.
2. `flutter devices` should list `sdk gphone64 x86 64 • emulator-5554 • android-x64`.
3. `flutter run`
4. **Networking:** inside the emulator, `localhost` means the emulator itself. The host PC is reachable at **`10.0.2.2`**, so the app's API URL is `http://10.0.2.2:4000/api/v1`. Our apps take this as a build flag:
   ```powershell
   flutter run --dart-define=API_BASE_URL=http://10.0.2.2:4000/api/v1
   ```

### Physical Android phone
1. On the phone: **Settings → About phone** → tap **Build number** 7 times, which enables Developer options.
2. **Settings → System → Developer options** → turn on **USB debugging**.
3. Connect by USB cable. On the phone, tap **Allow** on the "Allow USB debugging?" prompt (tick "Always allow from this computer").
4. Check the connection:
   ```powershell
   flutter devices
   ```
   Your phone's model should appear. If not, try another cable/port and install your phone maker's USB driver (Samsung, Tecno, Infinix, etc.).
5. Let the phone reach your PC's API through the USB cable (the simplest option, no Wi-Fi or firewall setup):
   ```powershell
   adb reverse tcp:4000 tcp:4000
   flutter run --dart-define=API_BASE_URL=http://localhost:4000/api/v1
   ```
   `adb` is in `%LOCALAPPDATA%\Android\Sdk\platform-tools`. Add that folder to PATH if the command is not found. Re-run `adb reverse` each time you reconnect the phone.

---

## STEP 13 — Development rule

From here we proceed phase by phase (Section 51). Each phase has a file `docs/phases/PHASE-NN.md` that starts with:

```text
Current phase · Goal · Files being created · Database changes · API changes ·
Flutter changes · How to test · Expected result
```

A phase is finished only when its tests pass and its "Expected result" has been seen working.
