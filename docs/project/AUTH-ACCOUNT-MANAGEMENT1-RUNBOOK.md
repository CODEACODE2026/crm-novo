# AUTH_ACCOUNT_MANAGEMENT1 Runbook

## Scope

This runbook deploys migration 68 and the revocable account-session runtime. It never edits an
environment file through the Web interface and never runs the admin seed after the initial account
exists.

## Invariants

- Migrations 1 through 67 remain byte-for-byte unchanged.
- Migration 68 is additive. The previous runtime can read its existing tables while the new auth
  columns and tables remain present.
- Every JWT created before this release lacks `sid`, `fid`, and `av`; the new runtime rejects it.
- Password changes and administrative recovery increment `authVersion` and revoke every session in
  the same database transaction.
- Never restore an old `JWT_SECRET`; doing so can reactivate a stateless token in a legacy runtime.
- Never run a seed from a legacy runtime during rollback. Its historical seed can overwrite the
  database password from `ADMIN_PASSWORD`.

## Preflight

1. Confirm the release commit and tree.
2. Confirm PostgreSQL backup and restore readiness.
3. Confirm the runtime has a strong `JWT_SECRET`, `BCRYPT_ROUNDS=12..15`, and optional values:
   `AUTH_REFRESH_EXPIRES_DAYS=1..30` and
   `AUTH_REFRESH_CONCURRENCY_GRACE_SECONDS=1..15`.
4. Run `prisma validate`, generate the client, typecheck, tests, and build.
5. Confirm there are exactly 68 migration directories and only migration 68 differs from the
   approved 67-migration baseline.

## Migration and cutover

1. Announce that all existing browser sessions will require a new login.
2. Stop the previous API runtime before activating the new authentication runtime.
3. Apply migrations from the release artifact:

   ```bash
   ./node_modules/.bin/prisma migrate deploy --schema=prisma/schema.prisma
   ./node_modules/.bin/prisma migrate status --schema=prisma/schema.prisma
   ```

4. Do **not** run `prisma:seed` for an existing installation.
5. Start the new API and Web runtime.
6. Verify:
   - an old cookie receives 401;
   - login creates access and refresh cookies without returning tokens in JSON;
   - `/auth/me` succeeds;
   - refresh rotates once and parallel tabs stay valid;
   - logout revokes the current family;
   - logout-all revokes every family;
   - Web and SSE disconnect after revocation;
   - Billing, Recovery, PIX, Referrals and WhatsApp health remain unchanged.

## Rollback without token reactivation

Do not roll migration 68 down. Its schema is additive and the previous runtime tolerates the extra
columns and tables.

1. Stop the new runtime.
2. Create a **new** strong `JWT_SECRET` through the deployment secret manager. Do not reuse or
   restore the secret that signed any earlier JWT.
3. Start the previous runtime only after the new secret is installed.
4. Do not run the previous runtime's seed.
5. Require every operator to log in again. The new secret makes all previously issued and revoked
   JWTs cryptographically invalid to the legacy runtime.
6. Keep migration 68 tables for audit and for the next forward cutover.
7. On a later forward cutover, JWTs issued by the legacy runtime are rejected because they lack
   `sid`, `fid`, and `av`.

If secret rotation cannot be proven, rollback is blocked.

## Administrative recovery

Use only the compiled Node CLI from a private interactive terminal:

```bash
node dist/src/operations/recover-admin-access.js
```

The CLI accepts no credential arguments, requires a TTY, hides both password entries, never prints
the credential, reactivates only an existing ADMIN, increments `authVersion`, clears lockout,
revokes every prior session and writes an `ADMIN_RECOVERY` audit event atomically. If the admin does
not exist, use the create-only seed once; the recovery CLI never creates a new administrator.

## Incident decisions

- Reused refresh token outside the concurrency grace: revoke the entire session family and require
  login.
- Lost password: use the compiled recovery CLI; never change `ADMIN_PASSWORD` expecting startup to
  overwrite the database.
- Suspicious login failures: inspect sanitized `auth_security_events`; never log or export tokens,
  cookies, password hashes or passwords.
- Partial migration or unknown schema state: keep all runtimes stopped until `prisma migrate status`
  and the auth tables/columns are confirmed.
