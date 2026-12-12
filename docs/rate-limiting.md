# Syncraft request limits

## Configuration

The policy definitions are in `src/lib/ratePolicies.mjs`. Proxy rules apply per IP, including the shared upload group. Application rules use the authenticated account or company. An IP limit is a count of HTTP requests. A normal upload can make two requests, one for a signed URL and one to create the project. Each stage has its own per-account allowance.

| Environment | Default without RATE_LIMIT_MODE | Counter backend |
| --- | --- | --- |
| Local development and tests | enforce | Process memory if Upstash credentials are absent |
| Production builds, including preview | monitor | Upstash required for new paid work |

`RATE_LIMIT_MODE=monitor` records proposed denials and retains existing request guards. `RATE_LIMIT_MODE=enforce` applies the proposed thresholds. Changing thresholds does not change prices. The production mode has no automatic time-based switch. Monitor mode still applies authentication, request validation, billing safeguards and outage handling. Historical counters are separate from the new keys. A new deployment does not import prior counter state.

Use separate values of `VERCEL_ENV` or separate Redis databases for environments. Both `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` must be configured server-side. Each account operation uses a conditional Redis update and a unique release token. Only one writer can commit against a given account version. An unsuccessful admission returns before billing. A slot is temporary coordination. The database ledger and saved provider jobs are authoritative for payment and recovery.

## Operation rules

- New paid starts use a shared 10 per minute and two concurrent slots per account. Background removal is subject to the same two-slot ceiling. Separate Art and Logo Studio allow one active operation each. Each Text to Logo batch occupies a single slot, with separate receipts for its outputs.
- Extraction and the standalone vectorization stage have separate limits. Reusing a vector provider receipt, checking progress and saving an existing job do not consume a paid start. The automatic HD continuation of a paid extraction uses its existing durable project job and separate start, polling and save limits.
- PSD and ZIP preparation each have one independent export slot and are excluded from generation counts. Cached exports bypass new preparation.
- Normal request leases last six minutes. Separate Art, queued logo work and AI Edit use twenty-minute leases. Completion or a confirmed failure releases the slot earlier. Lease expiry only recovers capacity. It does not refund or resubmit a job.
- The local Separate Art pilot retains its staged-file validation and billing rules. A retry that reuses a staged result does not submit a new generation.
- HTTP 429 returns a machine-readable reason and a Retry-After value. Clients should keep existing work and wait. HTTP 503 with RATE_LIMIT_SERVICE_UNAVAILABLE means admission failed. Status and recovery routes can use bounded local counters during an outage.

## B2B billing dependency

The local migration `database/setup_b2b_generation_reservations.sql` depends on `database/b2b_schema.sql`. The generation handler and payment reconciliation job require these service-role RPCs. Without them new B2B generation cannot start. This migration is independent of the mode flag.

Supply a stable `Idempotency-Key` for retries of the same company, API key, mode and input. It must be 1–128 letters, digits or characters from `._:-`. A completed retry can return the saved result URL while the provider link remains valid. Pending, mismatched or failed key reuse returns 409. For clients omitting the key, each new request has a new billing identity. Duplicate suppression for those requests applies only while a matching operation is active and enforcement is enabled.

The wallet row is locked for reservation. The debit and pending receipt commit together. Settlement is idempotent. A successful result is only returned after settlement. On the existing daily payments schedule, the cleanup routine refunds up to 100 pending reservations older than 15 minutes per run. A hard interruption can therefore leave a pending debit until the next successful reconciliation. The 15-minute cutoff assumes the current 120-second synchronous B2B route deadline.

## Monitoring and local checks

The admin Rate limits section supports one hour, 24 hours and seven days. The event store retains up to 10,000 recent events for seven days. It contains hashed account identifiers and aggregate labels. IP-only events are excluded from account totals. Active slots expire automatically. Counts of provider 429 responses cover instrumented routes. Redis outages may only be visible in the server logs and the affected instance's local diagnostics.

Before a future release, verify the migration with a disposable database and test simultaneous starts against an isolated Redis instance. Review observed denials for 48–72 hours before deciding whether to enable enforcement. Compare affected account counts, multiple designers on one network, repeated exports and status polling. The mode flag changes admission limits only and does not roll back database changes.

Run `node --test tests/*.test.mjs` for the local suite. The database test uses an isolated, in-memory PostgreSQL engine when `PGLITE_MODULE` points to the local PGlite JavaScript entry point. It skips when unavailable. It never connects to Supabase.
