#!/usr/bin/env bash
set -euo pipefail

readonly EXPECTED_MIGRATOR_URL="https://ai-council-staging-migrator.scriblith.workers.dev"
readonly OIDC_AUDIENCE="ai-council-staging-migrations"
readonly EXPECTED_ENVIRONMENT_GATE_ACK="reviewers-main-only-3-phase-approval-v1"

phase="${1:-}"
case "$phase" in
  bootstrap)
    path="/v1/bootstrap"
    payload='{"action":"bootstrap"}'
    ;;
  plan)
    path="/v1/migrations/plan"
    payload='{"action":"plan"}'
    ;;
  apply)
    path="/v1/migrations/apply"
    payload='{"action":"apply"}'
    ;;
  smoke)
    path="/v1/smoke"
    payload='{"action":"smoke"}'
    ;;
  *)
    echo "Usage: $0 {bootstrap|plan|apply|smoke}" >&2
    exit 2
    ;;
esac

if [[ "${STAGING_MIGRATOR_URL:-}" != "$EXPECTED_MIGRATOR_URL" ]]; then
  echo "The staging migrator URL is not the exact pinned origin." >&2
  exit 1
fi

if [[ "${STAGING_ENVIRONMENT_GATE_ACK:-}" != "$EXPECTED_ENVIRONMENT_GATE_ACK" ]]; then
  echo "The protected staging-migrations Environment is not explicitly armed. Configure its reviewer and main-only rules, then set its STAGING_ENVIRONMENT_GATE_ACK variable." >&2
  exit 1
fi

if [[ "${GITHUB_EVENT_NAME:-}" != "workflow_dispatch" || "${GITHUB_REF:-}" != "refs/heads/main" ]]; then
  echo "Staging D1 actions are allowed only for manual dispatches from main." >&2
  exit 1
fi

if [[ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" || -z "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ]]; then
  echo "GitHub OIDC endpoint is unavailable." >&2
  exit 1
fi

oidc_url="${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=$OIDC_AUDIENCE"
oidc_json="$(curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
  --header "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
  "$oidc_url")"
id_token="$(printf '%s' "$oidc_json" | jq --exit-status --raw-output '.value')"

if [[ -z "$id_token" || "$id_token" == "null" ]]; then
  echo "GitHub did not return an OIDC token." >&2
  exit 1
fi
echo "::add-mask::$id_token"

curl --proto '=https' --tlsv1.2 --fail-with-body --silent --show-error \
  --max-time 840 \
  --request POST \
  --header "Authorization: Bearer $id_token" \
  --header "Content-Type: application/json" \
  --data-binary "$payload" \
  "$STAGING_MIGRATOR_URL$path"
