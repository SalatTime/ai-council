const DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;

function fail(code, status = 0, type = null) {
  const error = new Error(code);
  error.code = status || code;
  error.type = type;
  return error;
}

function requireSegment(value, name) {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    throw new TypeError("APPWRITE_" + name.toUpperCase() + "_INVALID");
  }
  return encodeURIComponent(value);
}

function appendQueries(url, queries = []) {
  if (!Array.isArray(queries) || queries.length > 100 ||
      queries.some((query) => typeof query !== "string" || query.length > 4096)) {
    throw new TypeError("APPWRITE_QUERIES_INVALID");
  }
  for (const query of queries) url.searchParams.append("queries[]", query);
}

async function readJsonResponse(response, maxBytes) {
  if (response.status === 204) return null;
  const declared = Number(response.headers?.get?.("content-length") || 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw fail("APPWRITE_RESPONSE_TOO_LARGE", response.status);
  }
  if (!response.body || typeof response.body.getReader !== "function") {
    const value = await response.text();
    if (new TextEncoder().encode(value).byteLength > maxBytes) {
      throw fail("APPWRITE_RESPONSE_TOO_LARGE", response.status);
    }
    try { return value ? JSON.parse(value) : null; }
    catch { throw fail("APPWRITE_RESPONSE_INVALID", response.status); }
  }

  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        throw fail("APPWRITE_RESPONSE_INVALID", response.status);
      }
      size += value.byteLength;
      if (size > maxBytes) {
        try { await reader.cancel(); } catch { /* Rejected response remains bounded. */ }
        throw fail("APPWRITE_RESPONSE_TOO_LARGE", response.status);
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* Reader may already be released. */ }
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw fail("APPWRITE_RESPONSE_INVALID", response.status); }
  try { return text ? JSON.parse(text) : null; }
  catch { throw fail("APPWRITE_RESPONSE_INVALID", response.status); }
}

/**
 * Minimal server-only TablesDB REST client implementing the exact method
 * surface consumed by AppwriteTablesStore. It does not expose its API key and
 * never logs request bodies, authorization headers, or provider data.
 */
export function createAppwriteTablesDBRestClient({
  endpoint,
  projectId,
  apiKey,
  fetchImpl = globalThis.fetch,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
}) {
  if (typeof endpoint !== "string" || typeof projectId !== "string" ||
      !projectId.trim() || typeof apiKey !== "string" || apiKey.length < 8 ||
      typeof fetchImpl !== "function" ||
      !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1024 ||
      maxResponseBytes > 4 * 1024 * 1024) {
    throw new TypeError("APPWRITE_REST_CLIENT_CONFIGURATION_INVALID");
  }

  let parsed;
  try { parsed = new URL(endpoint); }
  catch { throw new TypeError("APPWRITE_ENDPOINT_INVALID"); }
  const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if ((parsed.protocol !== "https:" && !local) ||
      parsed.username || parsed.password || parsed.search || parsed.hash ||
      !["", "/", "/v1"].includes(parsed.pathname) ||
      (!local && !parsed.hostname.endsWith(".cloud.appwrite.io"))) {
    throw new TypeError("APPWRITE_ENDPOINT_NOT_ALLOWED");
  }
  const base = parsed.origin + "/v1";
  const headers = Object.freeze({
    "x-appwrite-project": projectId,
    "x-appwrite-key": apiKey,
    "content-type": "application/json",
    "accept": "application/json",
  });

  async function call(method, path, { body, query = null } = {}) {
    const url = new URL(base + path);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null) {
          url.searchParams.set(key, String(value));
        }
      }
    }
    let response;
    try {
      response = await fetchImpl(url.toString(), {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
      });
    } catch {
      throw fail("APPWRITE_NETWORK_UNAVAILABLE");
    }
    let payload;
    try { payload = await readJsonResponse(response, maxResponseBytes); }
    catch (error) {
      if (error?.message === "APPWRITE_RESPONSE_TOO_LARGE" ||
          error?.message === "APPWRITE_RESPONSE_INVALID") throw error;
      throw fail("APPWRITE_RESPONSE_INVALID", response.status);
    }
    if (!response.ok) {
      const error = fail(
        "APPWRITE_REQUEST_FAILED",
        response.status,
        typeof payload?.type === "string" ? payload.type : null,
      );
      throw error;
    }
    return payload;
  }

  function rowPath(databaseId, tableId, rowId = null) {
    const basePath = "/tablesdb/" +
      requireSegment(databaseId, "database_id") +
      "/tables/" + requireSegment(tableId, "table_id") + "/rows";
    return rowId === null ? basePath : basePath + "/" + requireSegment(rowId, "row_id");
  }

  return Object.freeze({
    async createTransaction({ ttl = 60 } = {}) {
      if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 300) {
        throw new TypeError("APPWRITE_TRANSACTION_TTL_INVALID");
      }
      return call("POST", "/tablesdb/transactions", { body: { ttl } });
    },

    async updateTransaction({ transactionId, commit = false, rollback = false }) {
      if (!ID_PATTERN.test(transactionId || "") || commit === rollback) {
        throw new TypeError("APPWRITE_TRANSACTION_FINALIZE_INVALID");
      }
      return call("PATCH", "/tablesdb/transactions/" +
        requireSegment(transactionId, "transaction_id"), {
          body: { commit, rollback },
        });
    },

    async createRow({
      databaseId, tableId, rowId, data, permissions, transactionId,
    }) {
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new TypeError("APPWRITE_ROW_DATA_INVALID");
      }
      return call("POST", rowPath(databaseId, tableId), {
        body: {
          rowId: requireSegment(rowId, "row_id").replace(/%/g, "%"),
          data,
          ...(permissions === undefined ? {} : { permissions }),
          ...(transactionId === undefined ? {} : { transactionId }),
        },
      });
    },

    async getRow({ databaseId, tableId, rowId, queries = [], transactionId }) {
      const url = new URL(base + rowPath(databaseId, tableId, rowId));
      appendQueries(url, queries);
      if (transactionId !== undefined) {
        url.searchParams.set("transactionId", requireSegment(transactionId, "transaction_id"));
      }
      return call("GET", rowPath(databaseId, tableId, rowId) + url.search, {});
    },

    async updateRows({ databaseId, tableId, queries = [], data, transactionId }) {
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new TypeError("APPWRITE_ROW_DATA_INVALID");
      }
      return call("PATCH", rowPath(databaseId, tableId), {
        body: { queries, data, ...(transactionId === undefined ? {} : { transactionId }) },
      });
    },

    async updateRow({ databaseId, tableId, rowId, data, permissions, transactionId }) {
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new TypeError("APPWRITE_ROW_DATA_INVALID");
      }
      return call("PATCH", rowPath(databaseId, tableId, rowId), {
        body: {
          data,
          ...(permissions === undefined ? {} : { permissions }),
          ...(transactionId === undefined ? {} : { transactionId }),
        },
      });
    },

    async incrementRowColumn({
      databaseId, tableId, rowId, column, value, max, transactionId,
    }) {
      return call("PATCH", rowPath(databaseId, tableId, rowId) +
        "/" + requireSegment(column, "column") + "/increment", {
          body: {
            ...(value === undefined ? {} : { value }),
            ...(max === undefined ? {} : { max }),
            ...(transactionId === undefined ? {} : { transactionId }),
          },
        });
    },

    async decrementRowColumn({
      databaseId, tableId, rowId, column, value, min, transactionId,
    }) {
      return call("PATCH", rowPath(databaseId, tableId, rowId) +
        "/" + requireSegment(column, "column") + "/decrement", {
          body: {
            ...(value === undefined ? {} : { value }),
            ...(min === undefined ? {} : { min }),
            ...(transactionId === undefined ? {} : { transactionId }),
          },
        });
    },

    async deleteRow({ databaseId, tableId, rowId, transactionId }) {
      return call("DELETE", rowPath(databaseId, tableId, rowId), {
        body: transactionId === undefined ? {} : {
          transactionId: requireSegment(transactionId, "transaction_id"),
        },
      });
    },

    async listRows({ databaseId, tableId, queries = [], total = true }) {
      const url = new URL(base + rowPath(databaseId, tableId));
      appendQueries(url, queries);
      url.searchParams.set("total", String(total));
      return call("GET", rowPath(databaseId, tableId) + url.search, {});
    },
  });
}
