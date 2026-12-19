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
- After schema 68 is confirmed, never start a legacy stateless-auth runtime. Rotating
  `JWT_SECRET` does not make it safe because it would issue new non-revocable tokens.
- Both the candidate and contingency runtimes must declare `AUTH_SESSION_MODE=REVOCABLE_SCHEMA68`.
  The contingency changes only Referrals to `CONTINGENCY`; authentication remains schema-68-aware.

## Preflight

1. Confirm the release commit and tree.
2. Confirm PostgreSQL backup and restore readiness.
3. Confirm the runtime has a strong `JWT_SECRET`, `BCRYPT_ROUNDS=12..15`, and optional values:
   `AUTH_REFRESH_EXPIRES_DAYS=1..30` and
   `AUTH_REFRESH_CONCURRENCY_GRACE_SECONDS=1..15`.
4. Confirm `node --version` is exactly `v22.16.0` and verify the archive's internal manifest.
5. Set both sealed Prisma engine paths from the extracted archive and run:

   ```bash
   node dist/src/operations/inspect-auth-schema68.js
   ./node_modules/.bin/prisma migrate status --schema=prisma/schema.prisma
   ```

6. Confirm there are exactly 68 migration directories and migrations 1 through 67 match the
   approved baseline byte-for-byte.

## Uncertain migration COMMIT (fail-closed)

If the migration connection is lost or its COMMIT result is unknown, keep every API runtime
stopped. Run the compiled inspector and `prisma migrate status` with the sealed engines from the
archive. The inspector verifies the migration row and checksum plus every column, table, enum,
index and foreign key created by migration 68.

- `SCHEMA_67_CONFIRMED`: migration 68 did not commit; only the schema-68 candidate may apply it.
- `SCHEMA_68_CONFIRMED`: migration 68 committed; start only this release's candidate or
  contingency runtime.
- `INCOMPATIBLE_OR_PARTIAL` or exit code `2`: start nothing. Resolve the authoritative database
  state before any retry.

Never infer success from a disconnected client, and never start a legacy runtime after
`SCHEMA_68_CONFIRMED`.

## Migration and cutover

1. Announce that all existing browser sessions will require a new login.
2. Stop the previous API runtime before activating the new authentication runtime.
3. Apply migrations from the release artifact:

   ```bash
   export PRISMA_QUERY_ENGINE_LIBRARY="$PWD/prisma-engines/libquery_engine-debian-openssl-1.1.x.so.node"
   export PRISMA_SCHEMA_ENGINE_BINARY="$PWD/prisma-engines/schema-engine-debian-openssl-1.1.x"
   ./node_modules/.bin/prisma migrate deploy --schema=prisma/schema.prisma
   ./node_modules/.bin/prisma migrate status --schema=prisma/schema.prisma
   node dist/src/operations/inspect-auth-schema68.js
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

Do not roll migration 68 down. A legacy stateless-auth runtime is prohibited even though its SQL
queries might tolerate the additive columns and tables.

1. Stop the new runtime.
2. Preserve the current `JWT_SECRET`, database password hash, migration 68 tables and session/audit
   records. Do not seed.
3. Verify the packaged contingency identity has `SCHEMA_COMPATIBILITY=68`,
   `AUTH_SESSION_MODE=REVOCABLE_SCHEMA68` and `REFERRAL_RUNTIME_MODE=CONTINGENCY`.
4. Start only that contingency runtime. It preserves JWT `sid`/`fid`/`av` validation, refresh
   rotation, durable revocation and SSE termination while putting Referrals behind the FIX4 fence.
5. Confirm revoked and legacy JWTs remain rejected, current password still works, and the Referral
   fence is `CONTINGENCY`.

Rotate `JWT_SECRET` only for a separately confirmed secret-compromise incident. Rotation revokes
all access JWTs cryptographically and requires new login, but it never authorizes a legacy runtime.
If the schema-68-aware contingency archive or its identity cannot be proven, rollback is blocked.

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
  and `inspect-auth-schema68.js` confirm one complete state.
