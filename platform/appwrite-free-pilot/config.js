const DEFAULT_ALLOWED_HOST_SUFFIX = ".cloud.appwrite.io";

export class AppwritePilotConfigError extends Error {
  constructor(code) {
    super(code);
    this.name = "AppwritePilotConfigError";
    this.code = code;
  }
}

/**
 * Reads server-only Appwrite configuration. This module deliberately does not
 * create a client or enable live dispatch. The free-plan and billing state
 * must be verified separately by the project owner.
 */
export function readAppwritePilotConfig(env = process.env) {
  const endpoint = typeof env.APPWRITE_ENDPOINT === "string"
    ? env.APPWRITE_ENDPOINT.trim()
    : "";
  const projectId = typeof env.APPWRITE_PROJECT_ID === "string"
    ? env.APPWRITE_PROJECT_ID.trim()
    : "";
  const apiKey = typeof env.APPWRITE_API_KEY === "string"
    ? env.APPWRITE_API_KEY.trim()
    : "";

  if (!endpoint || !projectId || !apiKey) {
    throw new AppwritePilotConfigError("APPWRITE_SERVER_CONFIG_INCOMPLETE");
  }

  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new AppwritePilotConfigError("APPWRITE_ENDPOINT_INVALID");
  }

  const localDevelopment = parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1";
  const officialCloudHost = parsed.hostname.endsWith(DEFAULT_ALLOWED_HOST_SUFFIX);

  if (parsed.protocol !== "https:" && !localDevelopment) {
    throw new AppwritePilotConfigError("APPWRITE_ENDPOINT_MUST_USE_HTTPS");
  }
  if (!localDevelopment && !officialCloudHost) {
    throw new AppwritePilotConfigError("APPWRITE_ENDPOINT_HOST_NOT_ALLOWED");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new AppwritePilotConfigError("APPWRITE_ENDPOINT_MUST_NOT_CONTAIN_CREDENTIALS");
  }
  if (parsed.pathname !== "" && parsed.pathname !== "/" && parsed.pathname !== "/v1") {
    throw new AppwritePilotConfigError("APPWRITE_ENDPOINT_PATH_NOT_ALLOWED");
  }

  return Object.freeze({
    endpoint: parsed.origin + (parsed.pathname === "/v1" ? "/v1" : ""),
    projectId,
    apiKey,
    liveDispatchEnabled: false,
    freePlanVerified: false,
  });
}
