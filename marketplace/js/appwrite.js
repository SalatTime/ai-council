/**
 * Minimal Appwrite REST client for a static site. It uses the browser session
 * cookie only: no API key, no server secret and no admin credential is ever
 * shipped to the browser.
 */
export class AppwriteError extends Error {
  constructor(message, { code = 0, type = "general_error", status = 0 } = {}) {
    super(message);
    this.name = "AppwriteError";
    this.code = code;
    this.type = type;
    this.status = status;
  }
}

export class ConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigurationError";
    this.code = "NOT_CONFIGURED";
  }
}

export const Query = {
  equal(attribute, ...values) {
    return JSON.stringify({ method: "equal", attribute, values });
  },
  notEqual(attribute, ...values) {
    return JSON.stringify({ method: "notEqual", attribute, values });
  },
  contains(attribute, value) {
    return JSON.stringify({ method: "contains", attribute, values: [value] });
  },
  limit(value) {
    return JSON.stringify({ method: "limit", values: [value] });
  },
  offset(value) {
    return JSON.stringify({ method: "offset", values: [value] });
  },
  orderAsc(attribute) {
    return JSON.stringify({ method: "orderAsc", attribute });
  },
  orderDesc(attribute) {
    return JSON.stringify({ method: "orderDesc", attribute });
  },
  search(attribute, value) {
    return JSON.stringify({ method: "search", attribute, values: [value] });
  },
};

export function isAppwriteConfigured(config) {
  const appwrite = config?.appwrite;
  if (!appwrite) return false;
  const endpoint = String(appwrite.endpoint || "");
  const projectId = String(appwrite.projectId || "");
  const databaseId = String(appwrite.databaseId || "");
  return (
    /^https:\/\/[^\s]+$/i.test(endpoint) &&
    projectId.length >= 5 &&
    !/placeholder|your-|changeme/i.test(projectId) &&
    databaseId.length >= 3
  );
}

function buildQueryString(queries) {
  if (!Array.isArray(queries) || queries.length === 0) return "";
  return `?${queries.map((query) => `queries[]=${encodeURIComponent(query)}`).join("&")}`;
}

export function createAppwriteClient({ config, fetchImpl = globalThis.fetch, sessionSecret = null } = {}) {
  if (!isAppwriteConfigured(config)) {
    throw new ConfigurationError("Appwrite is not configured. The app will stay in its labelled demo sandbox.");
  }
  if (typeof fetchImpl !== "function") throw new Error("A fetch implementation is required.");
  const endpoint = String(config.appwrite.endpoint).replace(/\/+$/, "");
  const projectId = config.appwrite.projectId;
  const databaseId = config.appwrite.databaseId;
  const collections = config.appwrite.collections;
  const functions = config.appwrite.functions || {};

  async function request(path, { method = "GET", body, headers = {} } = {}) {
    const requestHeaders = {
      "X-Appwrite-Project": projectId,
      Accept: "application/json",
      ...headers,
    };
    if (body !== undefined) requestHeaders["Content-Type"] = "application/json";
    if (sessionSecret) requestHeaders["X-Appwrite-Session"] = sessionSecret;

    const response = await fetchImpl(`${endpoint}${path}`, {
      method,
      credentials: "include",
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    if (response.status === 204) return null;
    const text = await response.text();
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { message: text };
      }
    }
    if (!response.ok) {
      throw new AppwriteError(payload?.message || "The request could not be completed.", {
        code: payload?.code || response.status,
        type: payload?.type || "general_error",
        status: response.status,
      });
    }
    return payload;
  }

  return {
    request,
    config,

    account: {
      async create({ email, password, name, userId = "unique()" }) {
        return request("/account", { method: "POST", body: { userId, email, password, name } });
      },
      async createEmailSession({ email, password }) {
        return request("/account/sessions/email", { method: "POST", body: { email, password } });
      },
      async get() {
        try {
          return await request("/account");
        } catch (error) {
          if (error instanceof AppwriteError && (error.status === 401 || error.code === 401)) return null;
          throw error;
        }
      },
      async deleteCurrentSession() {
        return request("/account/sessions/current", { method: "DELETE" });
      },
      async createRecovery({ email, url }) {
        return request("/account/recovery", { method: "POST", body: { email, url } });
      },
      async updateName(name) {
        return request("/account/name", { method: "PATCH", body: { name } });
      },
      async updatePassword({ password, oldPassword }) {
        return request("/account/password", { method: "PATCH", body: { password, oldPassword } });
      },
      async updateRecovery({ userId, secret, password, passwordAgain }) {
        return request("/account/recovery", { method: "PUT", body: { userId, secret, password, passwordAgain } });
      },
    },

    databases: {
      async createDocument(collectionKey, data, { documentId = "unique()", permissions = [] } = {}) {
        const collectionId = collections[collectionKey] || collectionKey;
        return request(`/databases/${databaseId}/collections/${collectionId}/documents`, {
          method: "POST",
          body: { documentId, data, permissions },
        });
      },
      async getDocument(collectionKey, documentId) {
        const collectionId = collections[collectionKey] || collectionKey;
        return request(`/databases/${databaseId}/collections/${collectionId}/documents/${documentId}`);
      },
      async listDocuments(collectionKey, queries = []) {
        const collectionId = collections[collectionKey] || collectionKey;
        return request(`/databases/${databaseId}/collections/${collectionId}/documents${buildQueryString(queries)}`);
      },
      async updateDocument(collectionKey, documentId, data, { permissions } = {}) {
        const collectionId = collections[collectionKey] || collectionKey;
        const body = { data };
        if (Array.isArray(permissions)) body.permissions = permissions;
        return request(`/databases/${databaseId}/collections/${collectionId}/documents/${documentId}`, {
          method: "PATCH",
          body,
        });
      },
      async deleteDocument(collectionKey, documentId) {
        const collectionId = collections[collectionKey] || collectionKey;
        return request(`/databases/${databaseId}/collections/${collectionId}/documents/${documentId}`, {
          method: "DELETE",
        });
      },
    },

    functions: {
      async execute(functionKey, payload, { async = false } = {}) {
        const functionId = functions[functionKey] || functionKey;
        const execution = await request(`/functions/${functionId}/executions`, {
          method: "POST",
          body: {
            body: JSON.stringify(payload),
            async,
            method: "POST",
            path: "/",
            headers: { "content-type": "application/json" },
          },
        });
        if (execution?.responseBody) {
          try {
            return JSON.parse(execution.responseBody);
          } catch {
            return execution.responseBody;
          }
        }
        return execution;
      },
    },
  };
}
