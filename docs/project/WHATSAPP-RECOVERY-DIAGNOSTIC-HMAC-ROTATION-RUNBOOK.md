# WhatsApp Recovery Diagnostic — HMAC Rotation Runbook

## Scope

This runbook applies only to `WHATSAPP_RECOVERY_DIAGNOSTIC_REFERENCE_KEY`.
It does not authorize enabling the diagnostic, applying migrations, deploying,
or querying production.

## Cryptographic domains

One dedicated secret is used with distinct, versioned HMAC domains:

- case references: `whatsapp-recovery-diagnostic:v1:`;
- administrator throttle identity: `whatsapp-recovery-diagnostic:rate:v1:`;
- per-administrator lock namespace: `whatsapp-recovery-diagnostic:admin-lock:v1:`.

Global slot locks use fixed, versioned names under
`whatsapp-recovery-diagnostic:global-lock:v1:` and contain no administrator
identity. The environment validator rejects reuse of JWT, provider encryption,
payment encryption, and KiraGo webhook secrets.

## Mandatory rotation procedure

1. Set `WHATSAPP_RECOVERY_DIAGNOSTIC_ENABLED=false` in the release configuration.
2. Deploy/restart only under a separately approved change and prove every API
   process reports the feature disabled.
3. Confirm there are no in-flight diagnostic transactions. Do not infer this
   from a single process; verify all API instances or wait for the configured
   transaction timeout to elapse.
4. Wait at least 60 seconds after the last possible admitted request. This
   drains the entire rolling throttle window.
5. Generate a new dedicated, high-entropy secret of at least 32 characters.
   Do not reuse JWT, provider, payment, webhook, database, or prior diagnostic
   credentials.
6. Install the new secret consistently on every API process while the feature
   remains disabled. Never run mixed old/new keys with the feature enabled.
7. Validate bootstrap, configuration equality by secret fingerprint only, and
   the disabled HTTP response. Never log or return the secret itself.
8. Re-run the PostgreSQL coordination, HTTP e2e, sanitization, and capacity
   gates in an approved environment.
9. Re-enable only under a separate authorization after all processes are on the
   same key and the production preflight is GO.

## Expected consequences

- Existing `caseRef` values change after rotation and must not be joined across
  key versions.
- Throttle administrator keys and per-administrator lock namespaces change.
  The mandatory disable/drain/wait sequence prevents rotation from resetting an
  active 4-per-60-second window or bypassing an in-flight lock.
- The dedicated throttle rows produced by the old key expire naturally; their
  cleanup is opportunistic and must be monitored.

## STOP conditions

Keep the feature disabled if any API instance has an unknown key version, an
evaluation may still be in flight, fewer than 60 seconds have elapsed, the
secret is reused or low entropy, bootstrap validation fails, or the environment
cannot prove consistent configuration across all processes.
