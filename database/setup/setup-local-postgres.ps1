# =============================================================================
# AfriCart - one-time local PostgreSQL setup (Windows)
#
# Run from the project folder:
#   powershell -ExecutionPolicy Bypass -File database\setup\setup-local-postgres.ps1
#
# It asks for the password of the "postgres" superuser (the one you chose when
# installing PostgreSQL), then creates the africart_app user and the africart_dev and
# africart_test databases with PostGIS. The africart_app password is read from
# backend\.env, so the two always match. Safe to run again.
# =============================================================================
param([string]$PgBin = "C:\Program Files\PostgreSQL\18\bin")
$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$envFile = Join-Path $projectRoot 'backend\.env'
$psql = Join-Path $PgBin 'psql.exe'
if (-not (Test-Path $psql)) { throw "psql.exe not found in $PgBin. Is PostgreSQL 18 installed?" }
if (-not (Test-Path $envFile)) { throw "backend\.env not found. Copy backend\.env.example to backend\.env first." }

$urlLine = Select-String -Path $envFile -Pattern '^DATABASE_URL=postgres(ql)?://africart_app:([^@]+)@' | Select-Object -First 1
if (-not $urlLine) { throw 'backend\.env must contain DATABASE_URL=postgres://africart_app:PASSWORD@localhost:5432/africart_dev' }
$appPassword = $urlLine.Matches[0].Groups[2].Value

Write-Host ''
Write-Host 'AfriCart - local PostgreSQL setup' -ForegroundColor Cyan
$secure = Read-Host 'Password of the "postgres" superuser (chosen when you installed PostgreSQL)' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  & $psql -h localhost -U postgres -d postgres -v ON_ERROR_STOP=1 -v "app_password=$appPassword" -f (Join-Path $PSScriptRoot 'create-databases.sql')
  if ($LASTEXITCODE -ne 0) { throw 'Setup failed (see the message above). If it says "password authentication failed", the postgres password was wrong - run this again.' }
  Write-Host ''
  Write-Host 'Done. Next, in the backend folder:  npm run db:migrate  then  npm run db:seed' -ForegroundColor Green
}
finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
}
