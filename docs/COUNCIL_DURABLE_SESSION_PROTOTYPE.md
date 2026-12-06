# Council durable-session prototype (isolated, not wired)

Status: design + prototype code only. Not deployed, not bound, and not reachable from the live Worker.

## Goal

Prototype a Durable Object SQLite-backed session log for Council sessions with:

- deterministic event persistence and replay,
- explicit idempotency boundaries,
- a persisted dispatch intent before any provider call,
- conservative `unknown + hold` handling for ambiguous post-dispatch outcomes,
- tenant/subject authorization on every session operation,
- no automatic retry after a provider may have been called.

## Non-goals and hard boundaries

This change does **not**:

- import the Durable Object into `worker/index.js` or change live request dispatch,
- add a `durable_objects` binding or `migrations` entry to any `wrangler*.toml`,
- deploy to production or staging,
- write to remote D1 or a remote Durable Object,
- call, enable, or configure any provider,
- change the existing Free-Only gateway, quota ledger, orchestrator, or migrations,
- merge or promote the prototype.

The DO class is guarded by `COUNCIL_SESSION_DO_ENABLED === "true"`. No committed configuration sets that variable. Its public `fetch()` handler returns `404 COUNCIL_SESSION_DO_NOT_WIRED` and never mutates state; session operations are RPC methods intended for a future authenticated Worker path only. The class extends the runtime `DurableObject` base class and calls `super(ctx, env)`, which is required for public methods to be exposed through RPC. The constructor performs no storage I/O: the schema is created lazily on the first enabled RPC or enabled alarm, so constructing, fetching, or alarming a disabled DO writes nothing.

## Files

- `src/council-session-store.js`: runtime-neutral SQLite state machine and schema.
- `worker/council-session-do.js`: Durable Object adapter around the state machine.
- `tests/council-session-do.test.js`: real-SQL tests using `node:sqlite` in memory.
- `docs/COUNCIL_DURABLE_SESSION_PROTOTYPE.md`: this design note.

No pre-existing runtime file is modified. The prototype adds the two modules and the test file; this stacked review-fix change modifies only those prototype files, their tests, and this documentation.

## Isolation model

1. **Separate module graph.** The prototype imports no gateway, adapter, quota-ledger, D1 repository, or secret-store module. Provider execution is an injected async function used only by tests.
2. **No binding.** No wrangler config references the class, so Cloudflare cannot instantiate it.
3. **Disabled by default.** Even if a future config binds the class, every RPC throws `COUNCIL_SESSION_DO_DISABLED` until an operator sets `COUNCIL_SESSION_DO_ENABLED=true` in a non-production environment. Constructing, fetching, or alarming a disabled object does not create tables or any other durable state.
4. **No public route.** `fetch()` always returns 404. A future Worker must authenticate first and then call RPC methods on the binding. The class extends the runtime `DurableObject` base class and calls `super(ctx, env)` so public methods are RPC-exposed.
5. **Per-tenant object key.** `sessionObjectKey(tenantId, sessionId)` includes the tenant, and every store operation re-checks the tenant and subject stored in the session row. The adapter does not yet verify that its own Durable Object ID equals this key; a future Worker must route with the helper and the adapter should reject a mismatch before activation.

## Storage schema

All tables are namespaced with a `council_` prefix inside the DO's private SQLite database.

- `council_session`: session identity, owner tenant/subject, status, stage list, completed count, next event sequence, prompt (PUBLIC only), prompt fingerprint, timestamps, alarm due time.
- `council_session_event`: append-only events, primary key `(session_id, seq)`, unique `event_id`.
- `council_session_command`: idempotency ledger, primary key `(session_id, idempotency_key)`.
- `council_dispatch_intent`: one row per stage, with `dispatching | completed | unknown` status, reservation id, provider id, intent event sequence, and outcome event sequence.
- `council_provider_hold`: conservative per-session provider hold written when an outcome is ambiguous. This table is **DO-local and session-local only**. It is not the authoritative D1 `provider_controls.dispatch_hold` and it cannot block another session or another provider reservation. See the global-hold blocker below.

Event identifiers are deterministic: `"<sessionId>:<seq>"`. Replay is ordered by `seq`, never by wall clock.

## Session status machine

```
active --beginDispatch--> dispatching --completeDispatch--> active | completed
                                  \--markUnknown/lease alarm--> unknown_hold
active --recover (no intent)--> paused_recovery --resumeSession--> active
unknown_hold: terminal for automatic work; manual intervention required
completed: terminal
```

`paused_recovery` is only used when no dispatch intent was persisted, so no provider call can have happened under the prototype invariant. `unknown_hold` is used whenever an intent was persisted and the outcome is not proven.

## Dispatch invariant

`beginDispatch` performs one SQLite transaction that:

1. validates tenant, subject, session, stage order, and idempotency key,
2. inserts `council_dispatch_intent` with status `dispatching`,
3. appends the `stage.dispatch.intent` event,
4. moves the session to `dispatching` and persists an alarm deadline,
5. stores the idempotency result.

Only after that transaction returns may the caller invoke a provider. `runDispatchedStage` encodes that ordering. If the intent write fails, the transaction rolls back and the provider is never called. Tests assert this with a SQLite trigger that aborts the intent event insert.

After dispatch, any adapter error, timeout, invalid response, invalid usage, or result that names a provider other than the persisted `provider_id` is treated as ambiguous:

- append `stage.dispatch.unknown`,
- write a `council_provider_hold` row for the dispatched provider,
- move the session to `unknown_hold`,
- clear the alarm,
- never retry or select another provider automatically.

A mismatched `engine.providerId` is recorded in the unknown event as `reportedProviderId` for diagnostics, but the hold is applied to the dispatched provider. Model, family, and quota-unit identity are not persisted on the intent and are not checked by the store; that remains an integration blocker described below.

If the intent transaction commits but `setAlarm` fails, `beginDispatch` throws `COUNCIL_SESSION_ALARM_SCHEDULE_FAILED` and the caller must not dispatch. Replaying the same dispatch idempotency key is safe: it returns the stored result, does not call the provider, and retries the alarm for the still-dispatching session. There is no automatic compensation if the caller never retries; that requires operational monitoring.

## Idempotency boundaries

- Session creation, dispatch intent, completion, unknown marking, recovery, and resume each require a caller-supplied idempotency key.
- Replaying the same key returns the stored result without appending another event or calling a provider. For dispatch, the command is resolved after authorization but before current-state and stage-order checks, so replay still returns the original result after the stage completes or the session enters `unknown_hold`.
- A dispatch replay with the same key but a different stage, reservation, or provider is rejected with `IDEMPOTENCY_CONFLICT`.
- A different key for an already-intended stage is rejected while dispatching (`DISPATCH_IN_FLIGHT`). After completion, a different key for that stage is rejected by the normal stage-order or terminal-state checks.
- Duplicate alarm delivery is idempotent: the second delivery sees `unknown_hold` or `completed` and performs no write.
- A completion key that resolved to a hold (for example, a provider identity mismatch) returns that held result on replay rather than appending a second outcome.
- Internal alarm and recovery bookkeeping uses the `internal/` key namespace, which `IDEMPOTENCY_PATTERN` rejects for caller keys. A caller cannot pre-insert a command that makes an alarm or recovery transition a no-op.
- Duplicate completion/unknown calls return the stored outcome rather than appending duplicates.

## Crash recovery boundaries

- **Before intent persisted:** `recoverSession` appends `session.recovery.required`, moves to `paused_recovery`, and reports `safeToResume: true`. `resumeSession` can return it to `active` without a provider call.
- **After intent persisted, outcome unknown:** `recoverSession` or the lease alarm marks `unknown_hold`, records the provider hold, and reports `ambiguous: true`. `resumeSession` is refused.
- **After completion:** recovery and alarms are no-ops.
- **Alarm early delivery:** `handleAlarm` returns `reschedule` without mutation.
- **Alarm duplicate delivery:** no additional event, hold, or status change.
- **Alarm scheduling failure after the intent commit:** the session remains `dispatching`. The caller must not dispatch. Replaying the same dispatch key returns the stored result and retries the alarm without a provider call. If the caller never retries, operational monitoring must recover the session.
- **Provider identity mismatch on completion:** the store records `unknown_hold`, writes a hold for the dispatched provider, and records the reported provider in the unknown event. It never records `stage.completed`.

## Authorization and tenant isolation

Every public store method except the internal alarm lookup requires `tenantId`, `subjectId`, and `sessionId`. A missing row, wrong tenant, or wrong subject returns the same `SESSION_NOT_FOUND` error, so callers cannot probe for another tenant's session. `getSummary` never returns the prompt or answers; `readEvents` returns only the authorized session's events. The object key helper also separates tenants before a DO is addressed.

## Test matrix

| Area | Coverage |
| --- | --- |
| Event ordering | contiguous `seq`, deterministic event ids, fixed stage order |
| Replay | full replay across a new store instance, `afterSeq` suffix, empty tail |
| Idempotency | duplicate create/dispatch/complete/unknown, conflicting keys, dispatch replay after completion and after `unknown_hold`, internal key namespace |
| Dispatch boundary | intent visible before provider, rollback prevents provider call, alarm-scheduling failure replay |
| Ambiguous outcome | adapter throw, invalid outcome, and provider-identity mismatch produce `unknown_hold` + hold |
| Alarms | early reschedule, duplicate delivery, completed no-op, DO `alarm()` integration, no stale alarm on replay |
| Crash recovery | before intent, after intent, after completion, alarm scheduling failure after commit |
| Authorization | wrong tenant and wrong subject denied on every operation |
| Isolation | no Worker import, no wrangler binding, disabled DO creates no schema, 404 fetch, `DurableObject` base class |
| Verifier | trusted verifier can reject a model-identity mismatch as `unknown_hold` |

## Cloudflare API verification

Checked against the current Cloudflare Durable Objects documentation:

- `ctx.storage.sql.exec(query, ...bindings)` returns a `SqlStorageCursor`; `.toArray()` and `rowsWritten` are documented. The adapter consumes every cursor synchronously before returning.
- `ctx.storage.transactionSync(callback)` is available for SQLite-backed Durable Objects, invokes the callback synchronously, returns its result, and rolls back when the callback throws. The store passes only synchronous callbacks.
- `ctx.storage.setAlarm(timestamp)` and `deleteAlarm()` are the documented alarm APIs. Alarms are at-least-once and are retried with exponential backoff (up to 6 retries) when `alarm()` throws.
- Public methods are exposed through RPC only when the class inherits from the built-in `DurableObject` and calls `super(ctx, env)` (compatibility date 2024-04-03 or later). The class and tests were updated accordingly.
- Caveat: `rowsWritten` is a billing counter that can include index writes, not SQLite `changes()`. The test fake returns SQLite `changes`, so it does not model that difference. Current CAS updates touch no indexed columns, but this should be hardened (for example with `RETURNING` or an at-least-one-row check) before adding an index on an updated column.

## Local verification

- `npm run check`: exit 0.
- `npm test`: 293 tests, 293 pass, 0 fail.
- `node --test tests/council-session-do.test.js`: 30 tests, 30 pass, 0 fail.
- `python3 tests/test_quota_migration.py`: 47 tests, OK.
- `python3 tests/test_quota_concurrency.py`: 1 test, OK.
- `npm run registry:check`: `Registry valid. Active providers: 0 | Discovery queue: 4 | Default: BILLING_RISK`.
- GitHub CI: none. The `pull_request` workflows target `main`, and this stacked PR targets `feat/durable-session-prototype`. These are local results only.

## Known blockers before any activation

1. A future Worker route must authenticate with OIDC, resolve the tenant/subject, and then call the DO binding. This prototype deliberately does not add that route.
2. The DO must be bound in an isolated non-production config with a SQLite-backed class and a migration story. That is intentionally absent.
3. The current Free-Only gateway returns answers but does not expose a durable reservation/outcome callback. A future integration must persist the intent first, call the gateway, and route every ambiguous result to `markDispatchUnknown`.
4. Alarm delivery is at-least-once. The idempotent alarm handler is designed for that, but it still requires operational monitoring.
5. Prompt/answer retention and data-classification review are not completed. This prototype accepts only `PUBLIC` input and stores it in the session's private DO SQLite database; no retention job exists.
6. `promptFingerprint` is a deterministic FNV-1a fingerprint for diagnostics, not a cryptographic hash.
7. No remote SQLite/D1/DO writes, deployments, secrets, provider activations, or paid services are part of this change.
8. **Global provider hold is not implemented.** `council_provider_hold` is DO-local and session-local. It is not the authoritative D1 `provider_controls.dispatch_hold`, it cannot block other sessions or other provider reservations, and it does not move a quota reservation into an unknown state. Before activation, an ambiguous result must be durably handed off through an outbox or coordinator to the global provider-control and quota-ledger layers. Do not claim that this prototype currently enforces a global hold.
9. **Model/family/quota-unit identity is not bound to the dispatch intent.** Only `provider_id` is persisted. `completeDispatch` can reject a different provider, but it cannot verify that the returned model, family, or quota unit match what was reserved. Before activation, either persist expected values on the intent and compare them, or require a trusted verifier callback that attests the provider response. `runDispatchedStage`'s `validateOutcome` callback is optional and is not a trust boundary.
10. **The adapter does not bind itself to its Durable Object ID.** `sessionObjectKey(tenantId, sessionId)` exists, but the class never compares it with `ctx.id.name`. A future Worker must route with that helper, and the adapter should reject a mismatch before activation.
11. **Caller-supplied `now` reaches the store.** The RPC methods accept `now` for deterministic tests. A future Worker must not forward a client-supplied timestamp; it should use the server clock so a caller cannot force lease expiry or delay recovery.
12. **Alarm scheduling failure after commit is not automatically compensated.** The intent is durable and the caller must not dispatch. Replaying the same dispatch key retries the alarm, but a caller that never retries leaves the session `dispatching` until an operator or monitor intervenes. `alarm()` also does not catch unexpected store errors (for example `RECOVERY_STATE_INCONSISTENT`); Cloudflare retries an uncaught alarm only six times, so a persistently inconsistent object can lose its alarm.
13. **No GitHub CI runs for this branch.** The repository's `pull_request` workflows target `main`; this stacked PR targets `feat/durable-session-prototype`. Verification is local only until the base chain reaches a branch that triggers CI.
