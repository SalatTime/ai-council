import test from "node:test";
import assert from "node:assert/strict";
import {
  ALLOWED_FILTER_OPERATORS,
  createNeonDataClient,
  NeonDataError,
} from "../js/neon-data.js";
import { mapNeonError } from "../js/neon-store.js";

const DATA_URL = "https://ep-test-123.apirest.example/db/rest/v1";

function fakeFetch() {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { calls, fetchImpl };
}

function client(fetchImpl) {
  return createNeonDataClient({ dataApiUrl: DATA_URL, getToken: async () => "jwt-token", fetchImpl });
}

async function rejectsBeforeSending(run) {
  const { calls, fetchImpl } = fakeFetch();
  await assert.rejects(run(client(fetchImpl)), (error) => {
    assert.ok(error instanceof NeonDataError);
    assert.equal(error.code, "INVALID_QUERY");
    return true;
  });
  assert.equal(calls.length, 0, "a rejected query must not be sent");
}

test("the filter operator allowlist is closed and small", () => {
  assert.deepEqual([...ALLOWED_FILTER_OPERATORS].sort(), ["eq", "gt", "gte", "ilike", "in", "is", "like", "lt", "lte", "neq"]);
  for (const dangerous of ["or", "and", "not", "select", "eq.or", "eq%20or", "", "*"]) {
    assert.equal(ALLOWED_FILTER_OPERATORS.includes(dangerous), false, dangerous);
  }
});

test("an injected operator cannot rewrite the query grammar", async () => {
  await rejectsBeforeSending((data) => data.select("providers", { filters: { id: { ["eq.x&select"]: "*" } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { id: { ["eq&limit"]: 1 } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { id: { ["or=(id.eq.1,id.eq.2)"]: "x" } } }));
  await rejectsBeforeSending((data) => data.update("providers", { id: { ["eq,select"]: "1" } }, { name: "x" }));
  await rejectsBeforeSending((data) => data.remove("providers", { id: { ["eq)"]: "1" } }));
});

test("plain identifiers and comma-separated columns are still accepted", async () => {
  const { calls, fetchImpl } = fakeFetch();
  const data = client(fetchImpl);
  await data.select("providers", { columns: "id,name,verification_status", order: "name.asc,id.desc", limit: 100 });
  const url = decodeURIComponent(calls[0].url);
  assert.match(url, /select=id,name,verification_status/);
  assert.match(url, /order=name\.asc,id\.desc/);
  assert.match(url, /limit=100/);
});

test("column, table, order and limit inputs are allowlisted", async () => {
  await rejectsBeforeSending((data) => data.select("providers; drop table matchbrief.profiles", {}));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { "id,name": "1" } }));
  await rejectsBeforeSending((data) => data.select("providers", { columns: "*; select 1" }));
  await rejectsBeforeSending((data) => data.select("providers", { columns: "id,email--" }));
  await rejectsBeforeSending((data) => data.select("providers", { order: "name.asc; drop table x" }));
  await rejectsBeforeSending((data) => data.select("providers", { order: "name.sideways" }));
  await rejectsBeforeSending((data) => data.select("providers", { limit: 100000 }));
  await rejectsBeforeSending((data) => data.select("providers", { limit: 1.5 }));
  await rejectsBeforeSending((data) => data.insert("providers) ; --", { name: "x" }));
  await rejectsBeforeSending((data) => data.update("Providers", {}, { name: "x" }));
  await rejectsBeforeSending((data) => data.rpc("create_buyer_request; select 1", {}));
  await rejectsBeforeSending((data) => data.rpc("create_buyer_request", "not-an-object"));
});

test("hostile filter values stay encoded data and never become query syntax", async () => {
  const { calls, fetchImpl } = fakeFetch();
  const data = client(fetchImpl);
  const hostile = "x'&select=*&limit=1) or (1=1) --";
  await data.select("providers", { filters: { name: { eq: hostile }, id: { in: ["a&b", "c,d", "e)f"] } } });
  const url = calls[0].url;
  assert.equal(url.includes("&select=*&limit=1"), false, "value must not add query parameters");
  assert.equal(url.includes(" or (1=1)"), false);
  assert.match(url, /name=eq\.x%27%26select%3D%2A%26limit%3D1%29%20or%20%281%3D1%29%20--/);
  assert.match(url, /id=in\.\(a%26b,c%2Cd,e%29f\)/);
  assert.equal(url.split("?").length, 2, "exactly one query string");
});

test("hostile RPC arguments are sent as literal JSON data", async () => {
  const { calls, fetchImpl } = fakeFetch();
  const data = client(fetchImpl);
  const payload = "'; drop table matchbrief.profiles; --";
  await data.rpc("create_buyer_request", { p_brief: { notes: payload }, p_contact: { contactName: "a\"b" } });
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.p_brief.notes, payload, "the string is preserved verbatim as data");
  assert.equal(body.p_contact.contactName, 'a"b');
  assert.equal(calls[0].init.headers["Content-Profile"], "matchbrief");
});

test("a rejected query maps to a safe application error", () => {
  const mapped = mapNeonError(new NeonDataError("Unsupported filter operator", { status: 0, code: "INVALID_QUERY" }));
  assert.equal(mapped.ok, false);
  assert.equal(mapped.errors[0].code, "INVALID_QUERY");
  assert.equal(mapped.errors[0].message, "The request was rejected before it was sent.");
});
