/**
 * Public-only runtime configuration for the MatchBrief staging preview.
 * Neon Auth and Data API URLs are intentionally public; never add database
 * connection strings, API keys, service credentials or server secrets here.
 * This file is imported before config.js resolves the active backend.
 */
globalThis.MATCHBRIEF_CONFIG = Object.freeze({
  mode: "neon",
  neon: Object.freeze({
    authUrl: "https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth",
    dataApiUrl: "https://ep-lucky-shape-bhptx11e.apirest.c-10.eu-central-1.aws.neon.tech/aivendormap/rest/v1",
    providerDirectoryPageSize: 100,
  }),
  flags: Object.freeze({
    PAYMENT_ENABLED: false,
    CONTACT_UNLOCK_ENABLED: true,
    DEMO_SANDBOX_ENABLED: false,
  }),
});
