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

The DO class is guarded by `COUNCIL_SESSION_DO_ENABLED === "true"`. No committed configuration sets that variable. Its public `fetch()` handler returns `404 COUNCIL_SESSION_DO_NOT_WIRED` and never mutates state; session operations are RPC methods intended for a future authenticated Worker path only.

## Files

- `src/council-session-store.js`: runtime-neutral SQLite state machine and schema.
- `worker/council-session-do.js`: Durable Object adapter around the state machine.
- `tests/council-session-do.test.js`: real-SQL tests using `node:sqlite` in memory.
- `docs/COUNCIL_DURABLE_SESSION_PROTOTYPE.md`: this design note.

No existing runtime file is modified except the `npm run check` syntax list and this documentation.

## Isolation model

1. **Separate module graph.** The prototype imports no gateway, adapter, quota-ledger, D1 repository, or secret-store module. Provider execution is an injected async function used only by tests.
2. **No binding.** No wrangler config references the class, so Cloudflare cannot instantiate it.
3. **Disabled by default.** Even if a future config binds the class, every RPC throws `COUNCIL_SESSION_DO_DISABLED` until an operator sets `COUNCIL_SESSION_DO_ENABLED=true` in a non-production environment.
4. **No public route.** `fetch()` always returns 404. A future Worker must authenticate first and then call RPC methods on the binding.
5. **Per-tenant object key.** `sessionObjectKey(tenantId, sessionId)` includes the tenant, and every store operation re-checks the tenant and subject stored in the session row.

## Storage schema

All tables are namespaced with a `council_` prefix inside the DO's private SQLite database.

- `council_session`: session identity, owner tenant/subject, status, stage list, completed count, next event sequence, prompt (PUBLIC only), prompt fingerprint, timestamps, alarm due time.
- `council_session_event`: append-only events, primary key `(session_id, seq)`, unique `event_id`.
- `council_session_command`: idempotency ledger, primary key `(session_id, idempotency_key)`.
- `council_dispatch_intent`: one row per stage, with `dispatching | completed | unknown` status, reservation id, provider id, intent event sequence, and outcome event sequence.
- `council_provider_hold`: conservative per-session provider hold written when an outcome is ambiguous.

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

After dispatch, any adapter error, timeout, invalid response, or invalid usage is treated as ambiguous:

- append `stage.dispatch.unknown`,
- write a `council_provider_hold` row,
- move the session to `unknown_hold`,
- clear the alarm,
- never retry or select another provider automatically.

## Idempotency boundaries

- Session creation, dispatch intent, completion, unknown marking, recovery, and resume each require a caller-supplied idempotency key.
- Replaying the same key returns the stored result without appending another event.
- A different key for an already-intended stage is rejected (`DISPATCH_IN_FLIGHT` / `DISPATCH_ALREADY_INTENT`).
- Duplicate alarm delivery is idempotent: the second delivery sees `unknown_hold` or `completed` and performs no write.
- Duplicate completion/unknown calls return the stored outcome rather than appending duplicates.

## Crash recovery boundaries

- **Before intent persisted:** `recoverSession` appends `session.recovery.required`, moves to `paused_recovery`, and reports `safeToResume: true`. `resumeSession` can return it to `active` without a provider call.
- **After intent persisted, outcome unknown:** `recoverSession` or the lease alarm marks `unknown_hold`, records the provider hold, and reports `ambiguous: true`. `resumeSession` is refused.
- **After completion:** recovery and alarms are no-ops.
- **Alarm early delivery:** `handleAlarm` returns `reschedule` without mutation.
- **Alarm duplicate delivery:** no additional event, hold, or status change.

## Authorization and tenant isolation

Every public store method except the internal alarm lookup requires `tenantId`, `subjectId`, and `sessionId`. A missing row, wrong tenant, or wrong subject returns the same `SESSION_NOT_FOUND` error, so callers cannot probe for another tenant's session. `getSummary` never returns the prompt or answers; `readEvents` returns only the authorized session's events. The object key helper also separates tenants before a DO is addressed.

## Test matrix

| Area | Coverage |
| --- | --- |
| Event ordering | contiguous `seq`, deterministic event ids, fixed stage order |
| Replay | full replay across a new store instance, `afterSeq` suffix, empty tail |
| Idempotency | duplicate create/dispatch/complete/unknown, conflicting keys |
| Dispatch boundary | intent visible before provider, rollback prevents provider call |
| Ambiguous outcome | adapter throw and invalid outcome produce `unknown_hold` + hold |
| Alarms | early reschedule, duplicate delivery, completed no-op, DO `alarm()` integration |
| Crash recovery | before intent, after intent, after completion |
| Authorization | wrong tenant and wrong subject denied on every operation |
| Isolation | no Worker import, no wrangler binding, DO disabled by default, 404 fetch |

## Known blockers before any activation

1. A future Worker route must authenticate with OIDC, resolve the tenant/subject, and then call the DO binding. This prototype deliberately does not add that route.
2. The DO must be bound in an isolated non-production config with a SQLite-backed class and a migration story. That is intentionally absent.
3. The current Free-Only gateway returns answers but does not expose a durable reservation/outcome callback. A future integration must persist the intent first, call the gateway, and route every ambiguous result to `markDispatchUnknown`.
4. Alarm delivery is at-least-once. The idempotent alarm handler is designed for that, but it still requires operational monitoring.
5. Prompt/answer retention and data-classification review are not completed. This prototype accepts only `PUBLIC` input and stores it in the session's private DO SQLite database; no retention job exists.
6. `promptFingerprint` is a deterministic FNV-1a fingerprint for diagnostics, not a cryptographic hash.
7. No remote SQLite/D1/DO writes, deployments, secrets, provider activations, or paid services are part of this change.
