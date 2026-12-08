/**
 * Minimal Neon Data API client (PostgREST-compatible protocol).
 *
 * This static site has no bundler, so browser code cannot import the npm
 * `@neon/neon-js` package directly. The official package (currently
 * `@neon/neon-js@0.10.2`) requires a build step; this adapter implements the
 * same documented PostgREST RPC wire contract in dependency-free ESM. No
 * deprecated `@neondatabase/*` package is used.
 *
 * Every authenticated request carries the short-lived Neon Auth JWT in the
 * Authorization header. Row Level Security in PostgreSQL, not this client, is
 * the authorization boundary.
 */

export class NeonDataError extends Error {
  constructor(message, { status = 0, code = "", details = "", hint = "" } = {}) {
    super(message);
    this.name = "NeonDataError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.hint = hint;
  }
}

export class NeonDataConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "NeonDataConfigurationError";
    this.code = "NOT_CONFIGURED";
  }
}

function trimUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function isHttpsUrl(value) {
  return /^https:\/\/[^\s]+$/i.test(value);
}

/**
 * PostgREST query grammar is parsed from the URL, so an unvalidated operator,
 * column, table or order string could rewrite the query even though it cannot
 * reach SQL directly (RPC arguments are JSON). Every identifier and operator is
 * therefore checked against a closed allowlist and values are percent-encoded.
 */
const IDENTIFIER = /^[a-z][a-z0-9_]{0,62}$/;
const FILTER_OPERATORS = new Set(["eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "is", "in"]);
const ORDER_PART = /^[a-z][a-z0-9_]{0,62}(?:\.(?:asc|desc))?$/;
const MAX_LIMIT = 1000;

export const ALLOWED_FILTER_OPERATORS = Object.freeze([...FILTER_OPERATORS]);

function queryError(message) {
  return new NeonDataError(message, { status: 0, code: "INVALID_QUERY" });
}

function assertIdentifier(value, label) {
  const text = String(value ?? "");
  if (!IDENTIFIER.test(text)) throw queryError(`Invalid ${label} in a data request.`);
  return text;
}

function assertColumns(columns) {
  const text = String(columns ?? "").trim();
  if (!text) throw queryError("Invalid column selection in a data request.");
  if (text === "*") return "*";
  const parts = text.split(",").map((part) => part.trim());
  for (const part of parts) assertIdentifier(part, "column");
  return parts.join(",");
}

function assertOrder(order) {
  const text = String(order ?? "").trim();
  if (!text) throw queryError("Invalid ordering in a data request.");
  const parts = text.split(",").map((part) => part.trim());
  for (const part of parts) {
    if (!ORDER_PART.test(part)) throw queryError("Invalid ordering in a data request.");
  }
  return parts.join(",");
}

// RFC 3986 unreserved characters only. encodeURIComponent leaves ! ' ( ) * raw,
// which are PostgREST grammar characters, so they are escaped here as well.
function encodeStrict(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeValue(value) {
  if (Array.isArray(value)) {
    return `(${value.map((item) => encodeValue(item)).join(",")})`;
  }
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return encodeStrict(String(value));
  }
  throw queryError("Invalid filter value in a data request.");
}

function buildFilters(filters = {}) {
  const parts = [];
  for (const [column, condition] of Object.entries(filters)) {
    if (condition === undefined || condition === null) continue;
    assertIdentifier(column, "column");
    if (typeof condition === "object" && !Array.isArray(condition)) {
      for (const [operator, value] of Object.entries(condition)) {
        if (!FILTER_OPERATORS.has(operator)) throw queryError(`Unsupported filter operator "${operator}".`);
        if (operator === "in" && !Array.isArray(value)) throw queryError("The in operator requires an array value.");
        parts.push(`${encodeURIComponent(column)}=${operator}.${encodeValue(value)}`);
      }
    } else {
      parts.push(`${encodeURIComponent(column)}=eq.${encodeValue(condition)}`);
    }
  }
  return parts;
}

function parseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

export function isNeonDataConfigured(dataApiUrl) {
  return isHttpsUrl(trimUrl(dataApiUrl));
}

export function createNeonDataClient({
  dataApiUrl,
  schema = "matchbrief",
  getToken = async () => null,
  getAnonymousToken = async () => null,
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = trimUrl(dataApiUrl);
  if (!isNeonDataConfigured(base)) {
    throw new NeonDataConfigurationError("NEON_DATA_API_URL must be the public https Data API REST URL.");
  }
  if (typeof fetchImpl !== "function") throw new NeonDataConfigurationError("A fetch implementation is required.");
  if (!/^[a-z][a-z0-9_]*$/i.test(String(schema))) {
    throw new NeonDataConfigurationError("The Data API schema name is invalid.");
  }

  async function request(path, { method = "GET", body, headers = {}, auth = true, prefer = null } = {}) {
    const token = auth ? await getToken() : await getAnonymousToken();
    if (auth && !token) {
      throw new NeonDataError("Sign in to continue.", { status: 401, code: "AUTH_REQUIRED" });
    }
    if (!auth && !token) {
      throw new NeonDataError("Public access could not be authorised. Nothing was sent.", {
        status: 401,
        code: "ANONYMOUS_ACCESS_UNAVAILABLE",
      });
    }
    const verb = String(method).toUpperCase();
    const profileHeader = verb === "GET" || verb === "HEAD" ? "Accept-Profile" : "Content-Profile";
    const requestHeaders = {
      Accept: "application/json",
      [profileHeader]: schema,
      ...headers,
    };
    if (body !== undefined) requestHeaders["Content-Type"] = "application/json";
    if (token) requestHeaders.Authorization = `Bearer ${token}`;
    if (prefer) requestHeaders.Prefer = prefer;

    let response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        credentials: "omit",
        headers: requestHeaders,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      throw new NeonDataError("The MatchBrief backend could not be reached. Nothing was saved.", {
        status: 0,
        code: "BACKEND_UNAVAILABLE",
        details: error?.message || "",
      });
    }

    if (response.status === 204) return null;
    const text = await response.text();
    const payload = parseJson(text);
    if (!response.ok) {
      throw new NeonDataError(payload?.message || "The backend rejected the request.", {
        status: response.status,
        code: payload?.code || String(response.status),
        details: payload?.details || "",
        hint: payload?.hint || "",
      });
    }
    return payload;
  }

  function assertLimit(limit) {
    if (limit === null || limit === undefined) return null;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw queryError(`The limit must be an integer between 1 and ${MAX_LIMIT}.`);
    }
    return limit;
  }

  async function rpc(name, args = {}, options = {}) {
    const target = assertIdentifier(name, "function");
    if (!args || typeof args !== "object" || Array.isArray(args)) throw queryError("RPC arguments must be an object.");
    return request(`/rpc/${encodeURIComponent(target)}`, {
      method: "POST",
      body: args,
      auth: options.auth !== false,
      prefer: options.prefer || null,
    });
  }

  async function select(table, { columns = "*", filters = {}, order = null, limit = null, auth = true } = {}) {
    const target = assertIdentifier(table, "table");
    const query = [`select=${encodeURIComponent(assertColumns(columns))}`, ...buildFilters(filters)];
    if (order) query.push(`order=${encodeURIComponent(assertOrder(order))}`);
    const bounded = assertLimit(limit);
    if (bounded) query.push(`limit=${bounded}`);
    return request(`/${encodeURIComponent(target)}?${query.join("&")}`, { auth });
  }

  async function insert(table, values, { auth = true, returning = true } = {}) {
    const target = assertIdentifier(table, "table");
    return request(`/${encodeURIComponent(target)}`, {
      method: "POST",
      body: values,
      auth,
      prefer: returning ? "return=representation" : "return=minimal",
    });
  }

  async function update(table, filters, values, { auth = true, returning = true } = {}) {
    const target = assertIdentifier(table, "table");
    const query = buildFilters(filters);
    return request(`/${encodeURIComponent(target)}?${query.join("&")}`, {
      method: "PATCH",
      body: values,
      auth,
      prefer: returning ? "return=representation" : "return=minimal",
    });
  }

  async function remove(table, filters, { auth = true } = {}) {
    const target = assertIdentifier(table, "table");
    const query = buildFilters(filters);
    return request(`/${encodeURIComponent(target)}?${query.join("&")}`, {
      method: "DELETE",
      auth,
      prefer: "return=minimal",
    });
  }

  return { baseUrl: base, request, rpc, select, insert, update, remove };
}
