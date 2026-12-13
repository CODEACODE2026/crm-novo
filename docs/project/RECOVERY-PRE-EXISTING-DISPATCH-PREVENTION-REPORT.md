# Recovery pre-existing dispatch prevention

## Scope

This change prevents every Recovery dispatch created at or before the persisted
`activationCutoffAt` from reaching the provider, even when `scheduledFor` is in
the future. It does not change Billing, payment providers, WhatsApp history,
KiraGo integration, Prisma schema, or database migrations.

Baseline: `d5b1b17ba089d25c5ba4ae2616663c5e22710b3c`.

## Enforcement barriers

The dispatch must satisfy both temporal conditions:

- `createdAt > activationCutoffAt`
- `scheduledFor > activationCutoffAt && scheduledFor <= now`

The `createdAt` rule is enforced independently at:

1. candidate selection;
2. atomic `SCHEDULED|FAILED -> PROCESSING` acquisition;
3. the first processing read;
4. the second processing read after connection resolution;
5. a fresh database read immediately before `provider.sendText()`.

The canary remains constrained to one persisted `dispatchId` with a mandatory
future expiration. A canary never overrides the creation-time cutoff.

## Reconciliation behavior

Reconciliation now treats a dispatch created at or before the cutoff as
immutable for scheduling purposes: it does not clear its error, change its
status back to `SCHEDULED`, or move its schedule.

If a pre-cutoff campaign has a step whose dispatch is missing, reconciliation
does not create a replacement dispatch. This prevents an old campaign from
obtaining a new post-cutoff `createdAt` and bypassing the activation boundary.
New campaigns and dispatches genuinely created after the cutoff continue to
work, including eligible retries.

## Automated evidence

`apps/api/src/recovery/recovery.service.test.ts` covers:

- overdue pre-cutoff dispatches;
- pre-cutoff dispatches scheduled in the future;
- the exact cutoff boundary;
- new post-cutoff dispatches;
- post-cutoff versus pre-cutoff retries;
- acquisition-time mutation;
- mutation immediately before the provider call;
- reconciliation without re-enabling or rescheduling old dispatches;
- missing-dispatch reconciliation without recreation;
- persisted single-dispatch canary and expiration;
- concurrent scheduler ticks;
- policy changes before the remote call.

Validation performed:

- Recovery service test file: `48 passed`, `3 PostgreSQL tests skipped because
no test database URL was supplied`;
- PostgreSQL integration test in a disposable local database with all 65
  migrations: `3 passed`, including a pre-cutoff dispatch with a future
  schedule; database removed after the test;
- complete API suite: `2,110 passed`; database-dependent tests without an
  explicitly supplied test URL were skipped;
- API TypeScript typecheck and production build: PASS.

## Safe deployment procedure

No migration is required.

1. **Read-only preflight**
   - Confirm the candidate is built from the reviewed change based on
     `d5b1b17`.
   - Confirm Recovery remains disabled.
   - Record Billing state and provider configuration hashes without changing
     them.
   - Count Recovery dispatches with `createdAt <= activationCutoffAt`, grouped
     by status and whether `scheduledFor` is in the future. Do not update them.

2. **Stage only**
   - Build and validate the immutable application artifact.
   - Run the Recovery tests, API typecheck, and build.
   - Keep the active release and rollback symlink unchanged.

3. **Deploy authorization (separate)**
   - Require a specific approval for cutover/restart.
   - Keep Recovery disabled throughout cutover.
   - Start the candidate and verify API health, Billing state, provider
     configuration, and that no Recovery send occurred.

4. **Post-deploy read-only proof**
   - Confirm old Recovery rows are unchanged and no old row became `PROCESSING`
     or `SENT`.
   - Confirm the active application identity and health.
   - Confirm Billing and all payment-provider settings are unchanged.

5. **Recovery activation (separate authorization)**
   - Persist a new cutoff through the existing audited settings operation.
   - If a canary is used, persist exactly one new post-cutoff `dispatchId` and a
     short future expiration.
   - Audit one scheduler cycle. Stop on any old dispatch acquisition, policy
     mismatch, unexpected provider call, or state divergence.

6. **Rollback**
   - Disable Recovery before application rollback.
   - Roll back only the application release; no database rollback is needed.
   - Do not reactivate Recovery on code that lacks the creation-time barrier.

## GO / STOP

GO requires all automated checks to pass, Recovery disabled during deploy,
unchanged Billing/provider state, and zero sends before a separately authorized
activation.

STOP on any manifest mismatch, failed test/build/typecheck, changed provider or
Billing configuration, old dispatch acquisition, canary ambiguity/expiration,
or unexpected outbound provider call.
