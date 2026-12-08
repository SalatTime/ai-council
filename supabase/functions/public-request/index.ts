// Secure public employee request-link endpoint (scaffold only).
//
// This function is intentionally thin: it validates and forwards one minimal
// request to the SECURITY DEFINER RPC submit_public_request. It uses the public
// anon key, never a service-role key, and never returns workspace data.
//
// Deploy only after the migration is reviewed and applied to a dedicated
// Supabase project. Do not log the token or the request payload.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { sanitizePublicRequest } from "./validate.js";

const ALLOWED_ORIGIN = Deno.env.get("PUBLIC_REQUEST_ALLOWED_ORIGIN") ?? "*";
const MAX_BODY_BYTES = 20_000;

const corsHeaders = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Max-Age": "600",
  "Cache-Control": "no-store",
  Vary: "Origin",
};

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

function mapError(message: string): { status: number; error: string } {
  if (message.includes("RATE_LIMITED") || message.includes("LINK_RATE_LIMITED")) {
    return { status: 429, error: "RATE_LIMITED" };
  }
  if (
    message.includes("INVALID_LINK") ||
    message.includes("LINK_EXPIRED") ||
    message.includes("LINK_REVOKED") ||
    message.includes("LINK_EXHAUSTED")
  ) {
    return { status: 400, error: "INVALID_LINK" };
  }
  return { status: 400, error: "REQUEST_REJECTED" };
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
  }

  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) {
    return json(413, { ok: false, error: "PAYLOAD_TOO_LARGE" });
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, { ok: false, error: "INVALID_JSON" });
  }

  const token =
    typeof body === "object" && body !== null && typeof (body as { token?: unknown }).token === "string"
      ? (body as { token: string }).token
      : "";
  if (token.length < 32 || token.length > 128) {
    return json(400, { ok: false, error: "INVALID_LINK" });
  }

  const requestPayload =
    typeof body === "object" && body !== null ? (body as { request?: unknown }).request : undefined;
  const sanitized = sanitizePublicRequest(requestPayload);
  if (!sanitized.ok) {
    return json(400, { ok: false, error: sanitized.error });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !anonKey) {
    return json(503, { ok: false, error: "BACKEND_NOT_CONFIGURED" });
  }

  const supabase = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const { error } = await supabase.rpc("submit_public_request", {
    p_token: token,
    p_payload: sanitized.value,
  });

  if (error) {
    const mapped = mapError(error.message ?? "");
    return json(mapped.status, { ok: false, error: mapped.error });
  }

  // Never return the created request id or any workspace data to an anonymous caller.
  return json(200, { ok: true });
});
