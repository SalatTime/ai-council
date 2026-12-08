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

function encodeValue(value) {
  if (Array.isArray(value)) return `(${value.map(encodeValue).join(",")})`;
  return encodeURIComponent(String(value));
}

function buildFilters(filters = {}) {
  const parts = [];
  for (const [column, condition] of Object.entries(filters)) {
    if (condition === undefined || condition === null) continue;
    if (typeof condition === "object" && !Array.isArray(condition)) {
      for (const [operator, value] of Object.entries(condition)) {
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

  async function rpc(name, args = {}, options = {}) {
    return request(`/rpc/${encodeURIComponent(name)}`, {
      method: "POST",
      body: args,
      auth: options.auth !== false,
      prefer: options.prefer || null,
    });
  }

  async function select(table, { columns = "*", filters = {}, order = null, limit = null, auth = true } = {}) {
    const query = [`select=${encodeURIComponent(columns)}`, ...buildFilters(filters)];
    if (order) query.push(`order=${encodeURIComponent(order)}`);
    if (Number.isInteger(limit) && limit > 0) query.push(`limit=${limit}`);
    return request(`/${encodeURIComponent(table)}?${query.join("&")}`, { auth });
  }

  async function insert(table, values, { auth = true, returning = true } = {}) {
    return request(`/${encodeURIComponent(table)}`, {
      method: "POST",
      body: values,
      auth,
      prefer: returning ? "return=representation" : "return=minimal",
    });
  }

  async function update(table, filters, values, { auth = true, returning = true } = {}) {
    const query = buildFilters(filters);
    return request(`/${encodeURIComponent(table)}?${query.join("&")}`, {
      method: "PATCH",
      body: values,
      auth,
      prefer: returning ? "return=representation" : "return=minimal",
    });
  }

  async function remove(table, filters, { auth = true } = {}) {
    const query = buildFilters(filters);
    return request(`/${encodeURIComponent(table)}?${query.join("&")}`, {
      method: "DELETE",
      auth,
      prefer: "return=minimal",
    });
  }

  return { baseUrl: base, request, rpc, select, insert, update, remove };
}
