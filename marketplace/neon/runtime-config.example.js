/*
 * Public endpoints for the dedicated MatchBrief staging child branch
 * `matchbrief-staging` (`br-broad-dream-bhmo7ajm`), endpoint
 * `ep-lucky-shape-bhptx11e`, in project `aivendormap-cloud`
 * (`curly-mode-97320160`), database `aivendormap`.
 *
 * The trusted origin is https://matchbrief-pilot.onrender.com. Never use the
 * legacy AIVendorMap parent/default branch (`br-rapid-cell-bhjsgto7` /
 * `ep-winter-pond-bhi21lol`) or include server-side secrets.
 *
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
