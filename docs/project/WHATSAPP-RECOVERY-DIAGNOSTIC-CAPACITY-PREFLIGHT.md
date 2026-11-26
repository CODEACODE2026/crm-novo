# WhatsApp Recovery Diagnostic — Capacity Preflight

## Local gate

The local preflight runs only on a disposable PostgreSQL database whose name
starts with `crm_task5_isolated_`. It uses synthetic dispatches and must never
copy production data.

Execute the dispatch performance suite with
`RUN_DATABASE_DISPATCH_PERFORMANCE_TESTS=1`. The gate evaluates:

- 5,000, 50,000, and 250,000 dispatches;
- batch sizes 1, 5, 10, and 25;
- zero-match, partial-match (5/25), and full-match (25/25) selectivity;
- Billing and Recovery origins under the same blocking rule;
- one SQL statement per UNION evaluation;
- p50/p95 latency, payload, heap/RSS, `EXPLAIN (ANALYZE, BUFFERS)`, plan nodes,
  and indexes used.

Local acceptance limits for batch 25 are:

- p95 no greater than 2,000 ms in every selectivity profile;
- one SQL statement;
- response payload no greater than 4,096 bytes;
- exact result cardinality and expected blocked-case count;
- no writes or dispatch count changes except isolated synthetic fixture setup.

These are safety ceilings, not production SLOs.

## Environment-target gate — still pending

The feature remains disabled until a separately authorized preflight proves, in
an environment with production-equivalent PostgreSQL version, CPU, memory,
storage, statistics, connection pool, table cardinality, blocking-status
distribution, and phone/client selectivity:

1. p95 remains below the configured statement timeout with at least 50% margin;
2. two concurrent global evaluations remain within database CPU, I/O, buffer,
   connection, and lock budgets;
3. the UNION plan does not spill unexpectedly or cause unacceptable sequential
   scans under representative statistics;
4. the transaction and throttle timeouts fail closed and recover cleanly;
5. no production data is exported and no diagnostic result authorizes recovery;
6. rollback, runtime-role privileges, monitoring, and alert thresholds are
   approved.

Passing the local gate does not grant GO for migration, deploy, activation, or
production queries.
