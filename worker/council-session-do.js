/**
 * Isolated Durable Object adapter for the Council durable-session prototype.
 *
 * This class is NOT imported by worker/index.js and is NOT bound in any
 * wrangler configuration. It has no public mutation route: fetch() always
 * returns 404. A future authenticated Worker path may call the RPC methods.
 *
 * The class is disabled unless COUNCIL_SESSION_DO_ENABLED is explicitly "true".
 * No committed configuration sets that variable.
 */

import { DurableObject } from "cloudflare:workers";
import {
  createCouncilSessionStore,
  initializeCouncilSessionSchema,
} from "../src/council-session-store.js";

const DISABLED_CODE = "COUNCIL_SESSION_DO_DISABLED";
const NOT_WIRED_CODE = "COUNCIL_SESSION_DO_NOT_WIRED";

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
      // Cloudflare documents rowsWritten as a billing counter and requires
      // cursors to be fully consumed synchronously before the next await.
      cursor.toArray();
      return { changes: Number(cursor.rowsWritten ?? 0) };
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
    super(ctx, env);
    this.ctx = ctx;
    this.env = env ?? {};
    this.#sql = createDoSql(ctx.storage.sql);
    this.store = createCouncilSessionStore({
      sql: this.#sql,
      transaction: (fn) => ctx.storage.transactionSync(fn),
      now: () => Date.now(),
    });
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
    this.#ensureInitialized();
  }

  async createSession(input) {
    this.#assertEnabled();
    return this.store.createSession(input);
  }

  async getSummary(input) {
    this.#assertEnabled();
    return this.store.getSummary(input);
  }

  async readEvents(input) {
    this.#assertEnabled();
    return this.store.readEvents(input);
  }

  async getProviderHolds(input) {
    this.#assertEnabled();
    return this.store.getProviderHolds(input);
  }

  async beginDispatch(input) {
    this.#assertEnabled();
    const result = this.store.beginDispatch(input);
    if (result.status === "dispatching") {
      let alarmDueMs = result.alarmDueMs;
      if (result.replayed === true) {
        const summary = this.store.getSummary({
          tenantId: input.tenantId,
          subjectId: input.subjectId,
          sessionId: input.sessionId,
        });
        // A replay can outlive the dispatch it describes. Do not resurrect an
        // alarm for a stage that is no longer in flight.
        if (summary.status !== "dispatching") return result;
        alarmDueMs = summary.alarmDueMs ?? result.alarmDueMs;
      }
      try {
        await this.ctx.storage.setAlarm(alarmDueMs);
      } catch {
        // The intent is already committed. Do not let the caller dispatch if
        // the recovery alarm could not be scheduled.
        throw new Error("COUNCIL_SESSION_ALARM_SCHEDULE_FAILED");
      }
    }
    return result;
  }

  async completeDispatch(input) {
    this.#assertEnabled();
    const result = this.store.completeDispatch(input);
    if (result.status !== "dispatching") await this.ctx.storage.deleteAlarm();
    return result;
  }

  async markDispatchUnknown(input) {
    this.#assertEnabled();
    const result = this.store.markDispatchUnknown(input);
    if (result.status !== "dispatching") await this.ctx.storage.deleteAlarm();
    return result;
  }

  async recoverSession(input) {
    this.#assertEnabled();
    const result = this.store.recoverSession(input);
    if (result.status !== "dispatching") await this.ctx.storage.deleteAlarm();
    return result;
  }

  async resumeSession(input) {
    this.#assertEnabled();
    const result = this.store.resumeSession(input);
    if (result.status !== "dispatching") await this.ctx.storage.deleteAlarm();
    return result;
  }

  async alarm() {
    if (this.env.COUNCIL_SESSION_DO_ENABLED !== "true") {
      // Do not leave a repeating alarm on a disabled prototype.
      await this.ctx.storage.deleteAlarm();
      return;
    }
    this.#ensureInitialized();
    const identity = this.store.getSessionIdentity();
    if (!identity) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const result = this.store.handleAlarm({
      sessionId: identity.sessionId,
      now: Date.now(),
    });
    if (result.action === "reschedule") {
      await this.ctx.storage.setAlarm(result.alarmDueMs);
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  async fetch() {
    // No public route. Session work is reachable only through RPC from an
    // authenticated Worker binding, which is intentionally not wired yet.
    return json(404, { error: NOT_WIRED_CODE });
  }
}

export default CouncilSessionDurableObject;
