/*
 * These are the public endpoints for the isolated matchbrief-staging child branch.
 * The trusted origin is https://matchbrief-pilot.onrender.com. Never use the
 * default AIVendorMap branch or include server-side secrets.
 *
 * Do not use the default AIVendorMap branch Auth URL or Data API URL here.
 * Only public browser values belong in this file. Never put DATABASE_URL, a
 * Neon API key, a service-role token, PGPASSWORD or any other secret here.
 */
window.MATCHBRIEF_CONFIG = {
  mode: "neon",
  neon: {
    authUrl: "https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth",
    dataApiUrl: "https://ep-lucky-shape-bhptx11e.apirest.c-10.eu-central-1.aws.neon.tech/aivendormap/rest/v1",
  },
  flags: {
    PAYMENT_ENABLED: false,
    CONTACT_UNLOCK_ENABLED: true,
  },
};
