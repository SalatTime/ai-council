/*
 * Copy to marketplace/runtime-config.js only after the child branch
 * `matchbrief-staging` has Neon Auth and the Data API provisioned and the
 * trusted origin has been updated to https://matchbrief-pilot.onrender.com.
 *
 * Do not use the default AIVendorMap branch Auth URL or Data API URL here.
 * Only public browser values belong in this file. Never put DATABASE_URL, a
 * Neon API key, a service-role token, PGPASSWORD or any other secret here.
 */
window.MATCHBRIEF_CONFIG = {
  mode: "neon",
  neon: {
    authUrl: "https://<matchbrief-staging-auth-host>/aivendormap/auth",
    dataApiUrl: "https://<matchbrief-staging-data-api-host>/aivendormap/rest/v1",
  },
  flags: {
    PAYMENT_ENABLED: false,
    CONTACT_UNLOCK_ENABLED: true,
  },
};
