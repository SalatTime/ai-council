# P2 core consolidation — fix ledger

Branch: `integration/p2-core-consolidation` (Draft, targets `fix/p1-staging-bootstrap`, PR #32 head `f43dd8a`).
No existing PR, branch, deployment, or Cloudflare resource is modified by this change.

## Root cause

The independently reviewed P2 product and reliability work lived on a long stacked branch whose base was the PostHog telemetry branch (PR #18), not the P1 staging branch. Integrating it by branch name would have pulled PostHog ancestry, a telemetry transport, and an unrelated provider-seed migration into the P1 tree. The P2 work also overlapped P1 in one test file, so a blind fast-forward or merge was unsafe.

## Fix

- Started from the exact P1 head `f43dd8a` and squash-integrated the P2 chain, so the new branch has one parent and no PostHog ancestry.
- Reconstructed PR #19's intended delta (authenticated SSE frontend, native Auth0 bridge, shared docs/workflow updates) and removed every PostHog artifact.
- Applied the reviewed reliability deltas from #22 → #23 → #24 → #25 → #27 → #28.
- Included only the safe metadata-only part of #26: the registry downgrade to `QUARANTINED_CANDIDATE` (`proofOfFreeAccess: false`, `officialEvidence: []`) and its registry test assertion.
- Preserved all P1 staging bootstrap/migrator files and the P0 TAP gate.
- Added a roadmap P2 status block and normalized stale statements in the streaming, Auth0, and README docs.

## Included deltas

| PR | Included change |
| --- | --- |
| #19 | Authenticated SSE Council client (`web/council-stream.js`, config generator), Auth0 web/native bridge and Capacitor plugin, truthful stage UI. PostHog parts removed. |
| #22 | Pre-dispatch validation, adapter identity/usage checks, SSE liveness, stale-reservation cron in the staging config, fail-closed gateway paths. |
| #23 | Disconnect-race fix and separated health/readiness states. |
| #24 | Isolated Durable Object session-log prototype and its real-SQL tests. |
| #25 | Provider identity, dispatch replay, and disabled-by-default DO initialization. |
| #27 | DO identity, server clock, alarm recovery, and CAS hardening. |
| #28 | Bounded DO alarm retries across failed cleanup and resolved dispatches. |
| #26 (partial) | Registry metadata downgrade only. Migration and migration-dependent tests omitted. |

## Excluded / deferred

- **PR #18 / PostHog:** no PostHog SDK, project ID, event call, environment variable, config generator, doc, or telemetry transport remains. Removed `web/telemetry.js`, `web/posthog-config.js`, `scripts/write-posthog-config.js`, `tests/posthog-*.test.js`, both PostHog docs, the Android workflow step, and all `AICouncilTelemetry` calls. Telemetry is absent/no-op and transmits nothing.
- **PR #26 migration:** `migrations/0012_cloudflare_workers_ai_candidate.sql` is deliberately not added. Migration 0012 stays reserved for the P3 engine-identity schema (`engine_fingerprint`/`session_id`/`stage_index`), so P2 does not consume or renumber it. No provider row is seeded, so nothing can become dispatchable. Workers AI stays disabled/quarantined.
- **PR #29 / #30:** agent scaffolds left untouched for later.
- **P3/P4:** no architecture beyond what the included PR changes already provide.

## Guardrail verification

- D1 remains the only quota/hold authority. The DO prototype's `council_provider_hold` is documented as DO-local, non-authoritative, and unable to block another session or reservation; it is an explicit integration blocker before activation.
- Engine identity is checked at reserve/dispatch/result/settle; a mismatched provider/model or unverified usage fails closed into `unknown` + D1 provider hold.
- No request-lifetime retry after a dispatch marker; ambiguous outcomes never re-dispatch or switch provider.
- DO flag `COUNCIL_SESSION_DO_ENABLED` defaults to disabled (only tests set it to `"true"`). No `durable_objects` binding or `migrations` entry exists in any `wrangler*.toml`, and `worker/index.js` does not import the DO.
- Registry audit: `Active providers: 0`. No provider API calls, keys, quota seed, Worker AI/Groq activation, or paid fallback.
- No deployment, Wrangler run, workflow dispatch, or remote D1/DO/KV access was performed.

## Evidence / tests (local)

- Node 24.22.3 and Node 22.23.5 (official distribution, SHA-256 verified).
- `npm run check`: exit 0 on both Node versions.
- `npm test -- --test-reporter=tap`: **312 tests, 312 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo** on both Node versions.
- Focused run (`council-session-do`, `council-stream-client`, `auth-bridge`, `auth0-config`, `council-orchestrator`, `free-only-gateway`, `worker-entry`, `provider-registry`): 141 tests, 141 pass, 0 skipped.
- `python3 tests/test_quota_migration.py`: 47 tests, OK.
- `python3 tests/test_quota_concurrency.py`: 1 test, OK.
- `npm run registry:check`: `Registry valid. Active providers: 0 | Discovery queue: 4 | Default: BILLING_RISK`.
- The P0 TAP gate `node scripts/assert-tap-summary.js` returns exit 0.

## Residual risk and deferred items

1. **DO-local hold handoff.** Before the DO prototype can be activated, its local provider hold must be handed off to D1 `provider_controls`/quota-ledger through an outbox or coordinator. P2 keeps it disabled and non-authoritative.
2. **DO model/family/quota identity.** Only `provider_id` is persisted on the dispatch intent; model, family, and quota unit are not compared by the store. This stays an activation blocker.
3. **Auth0 is not configured.** The native/web bridge is default-disabled and has no real tenant, client ID, or built APK.
4. **Staging cron is not deployed.** The five-minute stale-reservation cron exists only in `wrangler.staging.toml`; no workflow was dispatched and no remote state changed.
5. **No remote verification.** All checks are local/offline. No staging D1, Durable Object, KV, or deployed Worker was read or written.
