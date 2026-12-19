# AUTH_ACCOUNT_MANAGEMENT1 Local Validation Report

## Scope

This release adds account management, revocable sessions, refresh rotation, password change,
effective logout, SSE revocation and an interactive administrative recovery CLI. It is based on
`main@66e42ee4924bdb6d27f2c1d56d2b1bd3aff4b02f` and does not include deployment or production
operations.

## Database and migration

- PostgreSQL: 12.22, disposable local cluster.
- Migration status: 68 migrations, schema up to date.
- Migration 68 SHA-256:
  `90741cce848f9c435156630f49aff5be1b1296dd1b7f1744f9d7c645335cd520`.
- The 67 migration files in the approved base were compared by Git blob identity: 67 checked,
  zero mismatches.
- Base migration manifest SHA-256:
  `64b1724000832003a2fef5dc32fe79d2d4357e28c9e9b1e99574523db3dc1912`.
- Migration 68 is additive. Rollback keeps its objects and requires rotation to a new JWT secret
  before a legacy runtime may start.

## Directed PostgreSQL proofs

The auth account suite passed 8/8 scenarios:

1. Legacy JWTs without `sid`, `fid` and `authVersion` are rejected.
2. Simultaneous refresh across tabs rotates safely without false family revocation.
3. Refresh reuse outside the concurrency grace revokes the complete family.
4. Password change updates the hash and globally revokes sessions atomically.
5. Refresh racing password change completes without deadlock or stale active session.
6. Logout racing refresh remains revoked after service restart.
7. Login lockout persists across restart and expires according to policy.
8. Passwords exceeding bcrypt's 72-byte boundary are rejected without state change.

Additional real proofs passed:

- Seed create-only preserved an existing user's name and password hash when rerun with old
  environment bootstrap values.
- The compiled recovery CLI accepted the secret only from a hidden TTY prompt, reactivated the
  existing ADMIN, changed the hash and revoked previous sessions.
- API startup, login and authenticated dashboard access ran against the migrated PostgreSQL 12.22
  database.

## Browser and SSE proofs

- Desktop 1440x900: real user identity and all three account actions were visible; the password
  dialog exposed current/new/confirmation fields with password-manager-safe autocomplete values.
- Mobile 390x844: the account menu rendered fully inside the viewport as a 374x209 bottom sheet.
- Logout redirected to `/login`, left zero auth cookies and caused the authenticated SSE subscriber
  to disconnect on the server.
- No browser page errors were observed.

## Regression gates

- API: 84 files passed, 14 PostgreSQL suites skipped by the default command; 2,163 tests passed and
  158 skipped. The new PostgreSQL auth suite was run separately and passed 8/8.
- Web: 54 files and 876 tests passed.
- Shared/API/Web typechecks: passed.
- API, Shared and optimized Next.js builds: passed.
- Prettier and ESLint: passed. Five pre-existing `<img>` warnings remain outside this scope.
- Production dependency audit: no high or critical vulnerability; five moderate advisories.
  High/critical advisories reported by the unfiltered audit are confined to pre-existing development
  tooling (`vitest`/`vite`/`eslint`) and did not change in this release's lockfile.

## Operational invariants

- Access and opaque refresh cookies are HttpOnly; refresh tokens are persisted only as SHA-256
  hashes.
- Password change, administrative recovery and logout-all revoke durable sessions and close SSE.
- The seed never overwrites an existing credential.
- No password, token, cookie, hash or recovery secret is written to application logs.
- Billing, Recovery, PIX, Referrals FIX4, WhatsApp, permissions and provider code remain covered by
  the full regression suites.
- No push, PR, merge, deployment, production access or KiraGo operation was performed.
