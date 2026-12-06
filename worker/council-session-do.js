/**
 * Isolated Durable Object adapter for the Council durable-session prototype.
 *
 * This class is NOT imported by worker/index.js and is NOT bound in any
 * wrangler configuration. It has no public mutation route: fetch() always
 * returns 404. A future authenticated Worker path may call the RPC methods.
 *
 * The class is disabled unless COUNCIL_SESSION_DO_ENABLED is explicitly "true".
 * No committed configuration sets that variable.
 *
 * Safety boundaries enforced here, not by callers:
 * - The object id name must equal sessionObjectKey(tenantId, sessionId).
 * - Client-supplied timestamps are discarded; the server clock is used.
 * - alarm() catches store errors and reschedules a bounded number of times.
 *   It never dispatches or retries a provider.
 */

import { DurableObject } from "cloudflare:workers";
import {
  createCouncilSessionStore,
  initializeCouncilSessionSchema,
  sessionObjectKey,
} from "../src/council-session-store.js";

const DISABLED_CODE = "COUNCIL_SESSION_DO_DISABLED";
const NOT_WIRED_CODE = "COUNCIL_SESSION_DO_NOT_WIRED";

export const DO_IDENTITY_MISMATCH = "COUNCIL_SESSION_DO_IDENTITY_MISMATCH";
export const DO_IDENTITY_UNAVAILABLE = "COUNCIL_SESSION_DO_IDENTITY_UNAVAILABLE";
export const ALARM_ERROR_STATE_KEY = "council-session-alarm-error-v1";
export const ALARM_ERROR_MAX_ATTEMPTS = 6;
export const ALARM_ERROR_BASE_DELAY_MS = 60_000;
export const ALARM_ERROR_MAX_DELAY_MS = 60 * 60_000;

function adapterError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function createDoSql(database) {
  if (!database || typeof database.exec !== "function") {
    throw new TypeError("Durable Object SQL storage required.");
  }
  return {
    exec(statement) {
      database.exec(statement).toArray();
    },
    all(query, ...bindings) {
      return database.exec(query, ...bindings).toArray();
    },
    get(query, ...bindings) {
      const rows = database.exec(query, ...bindings).toArray();
      return rows.length > 0 ? rows[0] : null;
    },
    run(query, ...bindings) {
      const cursor = database.exec(query, ...bindings);
      // Consume the cursor synchronously. rowsWritten is a billing counter that
      // can include index writes, so it is never used as SQLite changes().
      cursor.toArray();
      return { rowsWritten: Number(cursor.rowsWritten ?? 0) };
    },
  };
}

export class CouncilSessionDurableObject extends DurableObject {
  #initialized = false;
  #sql;

  constructor(ctx, env) {
    if (!ctx || !ctx.storage || !ctx.storage.sql ||
        typeof ctx.storage.transactionSync !== "function") {
      throw new TypeError("Durable Object SQLite storage is required.");
    }
    if (typeof ctx.storage.get !== "function" ||
        typeof ctx.storage.put !== "function" ||
        typeof ctx.storage.delete !== "function") {
      throw new TypeError("Durable Object key-value storage is required for alarm recovery.");
    }
    super(ctx, env);
    this.ctx = ctx;
    this.env = env ?? {};
    this.#sql = createDoSql(ctx.storage.sql);
    this.store = createCouncilSessionStore({
      sql: this.#sql,
      transaction: (fn) => ctx.storage.transactionSync(fn),
      now: () => this.#serverNow(),
    });
  }

  #serverNow() {
    return Date.now();
  }

  #ensureInitialized() {
    if (this.#initialized) return;
    initializeCouncilSessionSchema(this.#sql);
    this.#initialized = true;
  }

  #assertEnabled() {
    if (this.env.COUNCIL_SESSION_DO_ENABLED !== "true") {
      throw new Error(DISABLED_CODE);
    }
  }

  #assertObjectIdentity(tenantId, sessionId) {
    const name = this.ctx?.id?.name;
    if (typeof name !== "string" || name.length === 0) {
      throw adapterError(DO_IDENTITY_UNAVAILABLE);
    }
    const expected = sessionObjectKey(tenantId, sessionId);
    if (name !== expected) {
      throw adapterError(DO_IDENTITY_MISMATCH);
    }
  }

  // Drop any caller-supplied timestamp and stamp the request with the server
  // clock, so a client cannot move lease expiry, recovery, or alarm decisions.
  #rpcInput(input) {
    return { ...input, now: this.#serverNow() };
  }

  #prepare(input) {
    this.#assertEnabled();
    this.#assertObjectIdentity(input?.tenantId, input?.sessionId);
    this.#ensureInitialized();
  }

  async createSession(input) {
    const payload = this.#rpcInput(input);
    this.#prepare(payload);
    return this.store.createSession(payload);
  }

  async getSummary(input) {
    const payload = this.#rpcInput(input);
    this.#prepare(payload);
    return this.store.getSummary(payload);
  }

  async readEvents(input) {
    const payload = this.#rpcInput(input);
    this.#prepare(payload);
    return this.store.readEvents(payload);
  }

  async getProviderHolds(input) {
    const payload = this.#rpcInput(input);
    this.#prepare(payload);
    return this.store.getProviderHolds(payload);
  }

  async beginDispatch(input) {
    const payload = this.#rpcInput(input);
    this.#prepare(payload);
    const result = this.store.beginDispatch(payload);
    if (result.status === "dispatching") {
      let alarmDueMs = result.alarmDueMs;
      if (result.replayed === true) {
        const summary = this.store.getSummary({
          tenantId: payload.tenantId,
          subjectId: payload.subjectId,
          sessionId: payload.sessionId,
        });
        // A replay can outlive the dispatch it describes. Do not resurrect an
        // alarm for a stage that is no longer in flight.
        if (summary.status !== "dispatching") {
          await this.#clearAlarmErrorState();
          return result;
        }
        alarmDueMs = summary.alarmDueMs ?? result.alarmDueMs;
      }
      try {
        await this.ctx.storage.setAlarm(alarmDueMs);
      } catch {
        // The intent is already committed. Do not let the caller dispatch if
        // the recovery alarm could not be scheduled.
        throw new Error("COUNCIL_SESSION_ALARM_SCHEDULE_FAILED");
      }
      // A fresh dispatch starts a new alarm incident. Do not inherit a stale
      // attempt count from a dispatch that already finished.
      await this.#clearAlarmErrorState();
    }
    return result;
  }

  async #settleDispatch(result) {
    if (result.status === "dispatching") return result;
    await this.ctx.storage.deleteAlarm();
    // The dispatch is resolved, so any retry budget from an earlier alarm
    // error belongs to a finished incident and must not carry forward.
    await this.#clearAlarmErrorState();
    return result;
  }

  async completeDispatch(input) {
    const payload = this.#rpcInput(input);
    this.#prepare(payload);
    return this.#settleDispatch(this.store.completeDispatch(payload));
  }

  async markDispatchUnknown(input) {
    const payload = this.#rpcInput(input);
    this.#prepare(payload);
    return this.#settleDispatch(this.store.markDispatchUnknown(payload));
  }

  async recoverSession(input) {
    const payload = this.#rpcInput(input);
    this.#prepare(payload);
    return this.#settleDispatch(this.store.recoverSession(payload));
  }

  async resumeSession(input) {
    const payload = this.#rpcInput(input);
    this.#prepare(payload);
    return this.#settleDispatch(this.store.resumeSession(payload));
  }

  async #clearAlarmErrorState() {
    try {
      await this.ctx.storage.delete(ALARM_ERROR_STATE_KEY);
    } catch {
      // Best effort only. The durable session row is the source of truth.
    }
  }

  async #rescheduleAfterAlarmError(error) {
    const nowMs = this.#serverNow();
    const code = typeof error?.code === "string" ? error.code : "ALARM_HANDLER_ERROR";
    let attempts = 1;
    try {
      const previous = await this.ctx.storage.get(ALARM_ERROR_STATE_KEY);
      if (previous && Number.isSafeInteger(previous.attempts)) {
        attempts = previous.attempts + 1;
      }
    } catch {
      // Fall through with attempts = 1.
    }

    if (attempts > ALARM_ERROR_MAX_ATTEMPTS) {
      try {
        await this.ctx.storage.put(ALARM_ERROR_STATE_KEY, {
          attempts,
          code,
          exhausted: true,
          atMs: nowMs,
        });
      } catch {
        // No durable marker available; operators still see the original error.
      }
      try {
        await this.ctx.storage.deleteAlarm();
      } catch {
        // Nothing else can be done here without throwing out of alarm().
      }
      return;
    }

    const delay = Math.min(
      ALARM_ERROR_BASE_DELAY_MS * 2 ** (attempts - 1),
      ALARM_ERROR_MAX_DELAY_MS,
    );
    const nextDueMs = nowMs + delay;
    try {
      await this.ctx.storage.put(ALARM_ERROR_STATE_KEY, {
        attempts,
        code,
        exhausted: false,
        atMs: nowMs,
        nextDueMs,
      });
      await this.ctx.storage.setAlarm(nextDueMs);
    } catch {
      // A failed reschedule must not throw out of alarm() and burn the
      // runtime retry budget. The marker above is the last recovery signal.
      try {
        await this.ctx.storage.deleteAlarm();
      } catch {
        // Ignore a secondary failure.
      }
    }
  }

  async alarm() {
    if (this.env.COUNCIL_SESSION_DO_ENABLED !== "true") {
      // Do not leave a repeating alarm on a disabled prototype.
      try {
        await this.ctx.storage.deleteAlarm();
      } catch {
        // A disabled object must not throw out of alarm().
      }
      return;
    }

    try {
      this.#ensureInitialized();
      const identity = this.store.getSessionIdentity();
      if (!identity) {
        await this.ctx.storage.deleteAlarm();
        await this.#clearAlarmErrorState();
        return;
      }
      this.#assertObjectIdentity(identity.tenantId, identity.sessionId);
      const result = this.store.handleAlarm({
        sessionId: identity.sessionId,
        now: this.#serverNow(),
      });
      if (result.action === "reschedule") {
        await this.ctx.storage.setAlarm(result.alarmDueMs);
      } else {
        await this.ctx.storage.deleteAlarm();
      }
      // Clear the retry budget only after the alarm action succeeds. Clearing
      // before setAlarm/deleteAlarm would reset the counter on every failed
      // action and make the retry bound ineffective.
      await this.#clearAlarmErrorState();
    } catch (error) {
      await this.#rescheduleAfterAlarmError(error);
    }
  }

  async fetch() {
    // No public route. Session work is reachable only through RPC from an
    // authenticated Worker binding, which is intentionally not wired yet.
    return json(404, { error: NOT_WIRED_CODE });
  }
}

export default CouncilSessionDurableObject;
