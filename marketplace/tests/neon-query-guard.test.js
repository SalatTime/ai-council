import test from "node:test";
import assert from "node:assert/strict";
import {
  ALLOWED_FILTER_OPERATORS,
  createNeonDataClient,
  NeonDataError,
} from "../js/neon-data.js";
import { mapNeonError } from "../js/neon-store.js";

const DATA_URL = "https://ep-test-123.apirest.example/db/rest/v1";

/*
 * Parser replica of PostgREST v12.2.3 src/PostgREST/ApiRequest/QueryParams.hs,
 * the grammar documented at
 * https://docs.postgrest.org/en/v16/references/api/url_grammar.html:
 *
 *   pSingleVal   = toS <$> many anyChar
 *   pListVal     = lexeme (char '(') *> pListElement `sepBy1` char ',' <* lexeme (char ')')
 *   pListElement = try (pQuotedValue <* notFollowedBy (noneOf ",)"))
 *                  <|> (toS <$> many (noneOf ",)"))
 *   pQuotedValue = toS <$> (char '"' *> many pCharsOrSlashed <* char '"')
 *     pCharsOrSlashed = noneOf "\\\"" <|> (char '\\' *> anyChar)
 *   pTriVal      = null | unknown | true | false
 *
 * Scope: this is a replica, not the PostgREST server. It proves that the bytes
 * we emit percent-decode to a grammar string that parses to the intended
 * values. It says nothing about a live endpoint.
 */
function parseList(input) {
  let index = 0;
  const skipSpace = () => {
    while (index < input.length && /\s/.test(input[index])) index += 1;
  };
  const quoted = () => {
    if (input[index] !== '"') throw new Error("expected quote");
    index += 1;
    let value = "";
    while (index < input.length) {
      const character = input[index];
      if (character === '"') {
        index += 1;
        return value;
      }
      if (character === "\\") {
        index += 1;
        if (index >= input.length) throw new Error("dangling escape");
        value += input[index];
        index += 1;
        continue;
      }
      value += character;
      index += 1;
    }
    throw new Error("unterminated quote");
  };
  const element = () => {
    if (input[index] === '"') {
      const saved = index;
      try {
        const value = quoted();
        if (index >= input.length || input[index] === "," || input[index] === ")") return value;
      } catch {
        // fall through to the raw alternative, like the parser's `try`
      }
      index = saved;
    }
    const start = index;
    while (index < input.length && input[index] !== "," && input[index] !== ")") index += 1;
    return input.slice(start, index);
  };

  skipSpace();
  if (input[index] !== "(") throw new Error(`expected ( in ${input}`);
  index += 1;
  skipSpace();

  const items = [];
  for (;;) {
    items.push(element());
    skipSpace();
    if (input[index] === ",") {
      index += 1;
      skipSpace();
      continue;
    }
    if (input[index] === ")") {
      index += 1;
      break;
    }
    throw new Error(`unexpected ${JSON.stringify(input.slice(index))} in list`);
  }
  if (index !== input.length) throw new Error(`trailing characters after list: ${input.slice(index)}`);
  return items;
}

function parseTriVal(rest) {
  const value = rest.toLowerCase();
  if (!["null", "unknown", "true", "false"].includes(value)) throw new Error(`invalid trilean value: ${rest}`);
  return value;
}

function parseFilterValue(decoded) {
  const match = /^(not\.)?(in|is|eq|neq|gt|gte|lt|lte|like|ilike)\.([\s\S]*)$/.exec(decoded);
  if (!match) throw new Error(`unparseable filter: ${decoded}`);
  const [, negated, op, rest] = match;
  if (op === "in") return { negated: Boolean(negated), op, value: parseList(rest) };
  if (op === "is") return { negated: Boolean(negated), op, value: parseTriVal(rest) };
  return { negated: Boolean(negated), op, value: rest };
}

// Split on the raw `&` (before decoding), because a decoded value may itself
// contain an ampersand.
function filterPart(rawQuery, column) {
  const part = rawQuery.split("&").find((candidate) => candidate.startsWith(`${column}=`));
  return part ? decodeURIComponent(part) : "";
}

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

async function sendOne(operation) {
  const { calls, fetchImpl } = fakeFetch();
  await operation(client(fetchImpl));
  assert.equal(calls.length, 1, "exactly one request");
  const url = calls[0].url;
  return { url, query: decodeURIComponent(new URL(url).search.slice(1)), rawQuery: new URL(url).search.slice(1) };
}

async function rejectsBeforeSending(operation) {
  const { calls, fetchImpl } = fakeFetch();
  await assert.rejects(operation(client(fetchImpl)), (error) => {
    assert.ok(error instanceof NeonDataError, String(error));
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

test("an injected operator or identifier is rejected before any request", async () => {
  await rejectsBeforeSending((data) => data.select("providers", { filters: { id: { ["eq.x&select"]: "*" } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { id: { ["eq&limit"]: 1 } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { id: { ["or=(id.eq.1,id.eq.2)"]: "x" } } }));
  await rejectsBeforeSending((data) => data.update("providers", { id: { ["eq,select"]: "1" } }, { name: "x" }));
  await rejectsBeforeSending((data) => data.remove("providers", { id: { ["eq)"]: "1" } }));
  await rejectsBeforeSending((data) => data.select("providers; drop table matchbrief.profiles"));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { "id,name": "1" } }));
  await rejectsBeforeSending((data) => data.select("providers", { columns: "*; select 1" }));
  await rejectsBeforeSending((data) => data.select("providers", { columns: "id,email--" }));
  await rejectsBeforeSending((data) => data.select("providers", { order: "name.asc; drop table x" }));
  await rejectsBeforeSending((data) => data.select("providers", { order: "name.sideways" }));
  await rejectsBeforeSending((data) => data.select("providers", { limit: 100000 }));
  await rejectsBeforeSending((data) => data.insert("providers) ; --", { name: "x" }));
  await rejectsBeforeSending((data) => data.update("Providers", { id: "1" }, { name: "x" }));
  await rejectsBeforeSending((data) => data.rpc("create_buyer_request; select 1", {}));
  await rejectsBeforeSending((data) => data.rpc("create_buyer_request", "not-an-object"));
  // A dotted column would need PostgREST quoting; this schema has no such
  // identifier, so it fails closed instead of guessing.
  await rejectsBeforeSending((data) => data.select("providers", { filters: { "information.cpe": { like: "*MS*" } } }));
});

test("plain identifiers and comma-separated columns are still accepted", async () => {
  const { url, query } = await sendOne((data) =>
    data.select("providers", { columns: "id,name,verification_status", order: "name.asc,id.desc", limit: 100 }),
  );
  assert.match(query, /select=id,name,verification_status/);
  assert.match(query, /order=name\.asc,id\.desc/);
  assert.match(query, /limit=100/);
  assert.match(url, /select=id%2Cname%2Cverification_status/);
});

test("scalar values are never quoted, so eq keeps commas and quotes literally", async () => {
  const { query, rawQuery } = await sendOne((data) =>
    data.select("providers", {
      filters: { name: { eq: "Hebdon,John" }, tagline: { eq: 'say "hi"' }, code: { eq: "a.b:c*d(e)f" } },
    }),
  );
  assert.equal(query.includes('=eq."'), false, "a scalar value must never be wrapped in grammar quotes");
  assert.match(query, /name=eq\.Hebdon,John/);
  assert.match(query, /tagline=eq\.say "hi"/);
  assert.match(query, /code=eq\.a\.b:c\*d\(e\)f/);
  assert.deepEqual(parseFilterValue(filterPart(rawQuery, "name").slice("name=".length)), {
    negated: false,
    op: "eq",
    value: "Hebdon,John",
  });
});

test("like and ilike keep the documented wildcard form", async () => {
  const { url, query } = await sendOne((data) =>
    data.select("providers", { filters: { name: { like: "*MS*" }, tagline: { ilike: "*studio*" } } }),
  );
  assert.match(query, /name=like\.\*MS\*/);
  assert.match(query, /tagline=ilike\.\*studio\*/);
  assert.equal(url.includes("%2A"), false, "* must stay a wildcard");
});

test("in lists reproduce the official PostgREST grammar examples", async () => {
  const names = await sendOne((data) =>
    data.select("employees", { filters: { name: { in: ["Hebdon,John", "Williams,Mary"] } } }),
  );
  // Official: ?name=in.(%22Hebdon,John%22,%22Williams,Mary%22)
  assert.match(names.url, /name=in\.\(%22Hebdon%2CJohn%22,%22Williams%2CMary%22\)/);
  assert.match(names.query, /name=in\.\("Hebdon,John","Williams,Mary"\)/);
  assert.deepEqual(parseFilterValue(filterPart(names.rawQuery, "name").slice(5)).value, ["Hebdon,John", "Williams,Mary"]);

  const marks = await sendOne((data) =>
    data.select("marks", { filters: { name: { in: ['Quote:"', "Backslash:\\"] } } }),
  );
  // Official: ?name=in.(%22Quote:%5C%22%22,%22Backslash:%5C%5C%22)
  assert.match(marks.query, /name=in\.\("Quote:\\"","Backslash:\\\\"\)/);
  assert.deepEqual(parseFilterValue(filterPart(marks.rawQuery, "name").slice(5)).value, ['Quote:"', "Backslash:\\"]);
});

test("every PostgREST reserved character in a list element round-trips as data", async () => {
  const reserved = [",", ".", ":", "*", "(", ")", '"', "\\", "&", "=", "#", "+", "%", " ", "ü"];
  const values = reserved.map((character) => `a${character}b`);
  const { rawQuery } = await sendOne((data) => data.select("providers", { filters: { name: { in: values } } }));
  assert.deepEqual(parseFilterValue(filterPart(rawQuery, "name").slice(5)).value, values);

  const hostile = await sendOne((data) =>
    data.select("providers", { filters: { name: { in: ['x) or (1=1) --', "y&select=*"] } } }),
  );
  assert.equal(hostile.rawQuery.split("&").length, 2, "the value cannot add a parameter");
  assert.deepEqual(parseFilterValue(filterPart(hostile.rawQuery, "name").slice(5)).value, [
    "x) or (1=1) --",
    "y&select=*",
  ]);
});

test("numbers, booleans and empty strings stay deliberate in lists", async () => {
  const { query, rawQuery } = await sendOne((data) =>
    data.select("providers", { filters: { rank: { in: [1, 2, true] }, name: { in: [""] } } }),
  );
  assert.match(query, /rank=in\.\(1,2,true\)/);
  assert.match(query, /name=in\.\(""\)/);
  assert.deepEqual(parseFilterValue(filterPart(rawQuery, "rank").slice(5)).value, ["1", "2", "true"]);
  assert.deepEqual(parseFilterValue(filterPart(rawQuery, "name").slice(5)).value, [""]);
});

test("is accepts only null, true, false and unknown", async () => {
  const { query } = await sendOne((data) =>
    data.select("providers", { filters: { deleted_at: { is: null }, verified: { is: true } } }),
  );
  assert.match(query, /deleted_at=is\.null/);
  assert.match(query, /verified=is\.true/);
  assert.equal(parseFilterValue("is.null").value, "null");
  await rejectsBeforeSending((data) => data.select("providers", { filters: { verified: { is: "maybe" } } }));
});

test("unsupported filter values fail closed instead of being guessed", async () => {
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { eq: null } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { eq: { nested: 1 } } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { eq: [1, 2] } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { in: [] } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { in: "abc" } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { in: [null] } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { in: [{ a: 1 }] } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { in: [undefined] } } }));
});

test("update and delete refuse an empty or missing filter", async () => {
  await rejectsBeforeSending((data) => data.update("providers", {}, { name: "x" }));
  await rejectsBeforeSending((data) => data.update("providers", null, { name: "x" }));
  await rejectsBeforeSending((data) => data.update("providers", { name: undefined }, { name: "x" }));
  await rejectsBeforeSending((data) => data.update("providers", { name: null }, { name: "x" }));
  await rejectsBeforeSending((data) => data.remove("providers", {}));
  await rejectsBeforeSending((data) => data.remove("providers", null));
  await rejectsBeforeSending((data) => data.remove("providers", { id: undefined }));

  const { calls, fetchImpl } = fakeFetch();
  const data = client(fetchImpl);
  await data.update("providers", { id: { eq: "p1" } }, { name: "x" });
  await data.remove("providers", { id: { eq: "p1" } });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.method, "PATCH");
  assert.equal(calls[1].init.method, "DELETE");
});

test("the raw request path is not exposed to callers", () => {
  const { fetchImpl } = fakeFetch();
  const data = client(fetchImpl);
  assert.equal(typeof data.request, "undefined", "only the allowlisted helpers are public");
  assert.deepEqual(Object.keys(data).sort(), ["baseUrl", "insert", "remove", "rpc", "select", "update"]);
});

test("hostile RPC arguments are sent as literal JSON data", async () => {
  const { calls, fetchImpl } = fakeFetch();
  const data = client(fetchImpl);
  const payload = "'; drop table matchbrief.profiles; --";
  await data.rpc("create_buyer_request", { p_brief: { notes: payload }, p_contact: { contactName: 'a"b' } });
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

test("every reserved character emits an exact, documented URL in a list value", async () => {
  // Each expectation is the exact bytes on the wire. PostgREST reserved
  // characters ( , . : * ( ) ) plus the quote/backslash escapes and the
  // URL-significant & = # + % all keep their meaning.
  const cases = [
    ["comma", { in: ["a,b"] }, "name=in.(%22a%2Cb%22)"],
    ["dot", { in: ["a.b"] }, "name=in.(%22a.b%22)"],
    ["colon", { in: ["a:b"] }, "name=in.(%22a%3Ab%22)"],
    ["asterisk", { in: ["a*b"] }, "name=in.(%22a*b%22)"],
    ["open parenthesis", { in: ["a(b"] }, "name=in.(%22a(b%22)"],
    ["close parenthesis", { in: ["a)b"] }, "name=in.(%22a)b%22)"],
    ["double quote", { in: ['a"b'] }, "name=in.(%22a%5C%22b%22)"],
    ["backslash", { in: ["a\\b"] }, "name=in.(%22a%5C%5Cb%22)"],
    // URL-significant, not grammar-significant: percent-encoding alone is the
    // correct and sufficient treatment, and the element needs no quotes.
    ["ampersand", { in: ["a&b"] }, "name=in.(a%26b)"],
    ["equals", { in: ["a=b"] }, "name=in.(a%3Db)"],
    ["hash", { in: ["a#b"] }, "name=in.(a%23b)"],
    ["plus", { in: ["a+b"] }, "name=in.(a%2Bb)"],
    ["percent", { in: ["a%b"] }, "name=in.(a%25b)"],
    ["space", { in: ["a b"] }, "name=in.(a%20b)"],
    ["empty string", { in: [""] }, "name=in.(%22%22)"],
    ["plain value", { in: ["ab"] }, "name=in.(ab)"],
    ["number", { in: [1] }, "name=in.(1)"],
    ["two values", { in: ["a,b", "c"] }, "name=in.(%22a%2Cb%22,c)"],
  ];

  for (const [label, filter, expected] of cases) {
    const { rawQuery, query } = await sendOne((data) => data.select("providers", { filters: { name: filter } }));
    assert.equal(rawQuery, `select=*&${expected}`, label);
    assert.equal(rawQuery.split("&").length, 2, `${label}: a value cannot add a parameter`);
    assert.deepEqual(parseFilterValue(filterPart(rawQuery, "name").slice(5)).value, filter.in.map(String), `${label}: grammar`);
    assert.ok(query.length > 0);
  }
});

test("scalar values stay literal and never gain grammar quotes", async () => {
  const cases = [
    ["comma", { eq: "a,b" }, "name=eq.a%2Cb"],
    ["ampersand", { eq: "a&b" }, "name=eq.a%26b"],
    ["equals", { eq: "a=b" }, "name=eq.a%3Db"],
    ["hash", { eq: "a#b" }, "name=eq.a%23b"],
    ["plus", { eq: "a+b" }, "name=eq.a%2Bb"],
    ["percent", { eq: "a%b" }, "name=eq.a%25b"],
    ["space", { eq: "a b" }, "name=eq.a%20b"],
    ["double quote", { eq: 'a"b' }, "name=eq.a%22b"],
    ["backslash", { eq: "a\\b" }, "name=eq.a%5Cb"],
    ["parentheses", { eq: "a(b)c" }, "name=eq.a(b)c"],
    ["dot", { eq: "a.b" }, "name=eq.a.b"],
    ["colon", { eq: "a:b" }, "name=eq.a%3Ab"],
    ["asterisk", { eq: "a*b" }, "name=eq.a*b"],
    ["like wildcard", { like: "*MS*" }, "name=like.*MS*"],
    ["ilike wildcard", { ilike: "*studio*" }, "name=ilike.*studio*"],
  ];

  for (const [label, filter, expected] of cases) {
    const { rawQuery, query } = await sendOne((data) => data.select("providers", { filters: { name: filter } }));
    assert.equal(rawQuery, `select=*&${expected}`, label);
    assert.equal(rawQuery.split("&").length, 2, `${label}: a value cannot add a parameter`);
    assert.equal(query.includes('=eq."'), false, `${label}: no grammar quotes on a scalar`);
    const operator = Object.keys(filter)[0];
    const parsed = parseFilterValue(filterPart(rawQuery, "name").slice("name=".length));
    assert.equal(parsed.op, operator, label);
    assert.equal(parsed.value, filter[operator], `${label}: the value is unchanged`);
  }
});

test("non-finite numbers and non-literal types are rejected before any request", async () => {
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { eq: NaN } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { eq: Infinity } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { eq: -Infinity } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { eq: () => "x" } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { eq: Symbol("x") } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { in: [NaN] } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { in: [Infinity] } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { name: { in: [() => "x"] } } }));

  // bigint and finite numbers are legitimate literals
  const { rawQuery } = await sendOne((data) => data.select("providers", { filters: { rank: { in: [1n, 2] }, score: { gte: 1.5 } } }));
  assert.match(rawQuery, /rank=in\.\(1,2\)/);
  assert.match(rawQuery, /score=gte\.1\.5/);
});

test("is accepts the documented trilean values only", async () => {
  const { rawQuery } = await sendOne((data) =>
    data.select("providers", { filters: { a: { is: null }, b: { is: true }, c: { is: false }, d: { is: "unknown" } } }),
  );
  assert.match(rawQuery, /a=is\.null/);
  assert.match(rawQuery, /b=is\.true/);
  assert.match(rawQuery, /c=is\.false/);
  assert.match(rawQuery, /d=is\.unknown/);
  await rejectsBeforeSending((data) => data.select("providers", { filters: { a: { is: 1 } } }));
  await rejectsBeforeSending((data) => data.select("providers", { filters: { a: { is: "" } } }));
});

test("RPC arguments stay JSON literals and never leak into the URL", async () => {
  const { calls, fetchImpl } = fakeFetch();
  const data = client(fetchImpl);
  const args = { p_brief: { title: "a,b&c=d#e", notes: "'; drop table matchbrief.profiles; --" }, p_contact: { name: 'x"y\\z' } };
  await data.rpc("create_buyer_request", args);

  assert.equal(calls[0].url, `${DATA_URL}/rpc/create_buyer_request`, "no query string on an RPC call");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.equal(calls[0].init.headers["Content-Profile"], "matchbrief");
  assert.equal(calls[0].init.body, JSON.stringify(args), "the body is the JSON encoding, byte for byte");
  assert.deepEqual(JSON.parse(calls[0].init.body), args);
});

test("the parser replica itself follows the documented grammar", () => {
  assert.deepEqual(parseList('("Hebdon,John","Williams,Mary")'), ["Hebdon,John", "Williams,Mary"]);
  assert.deepEqual(parseList('("Quote:\\"","Backslash:\\\\")'), ['Quote:"', "Backslash:\\"]);
  assert.deepEqual(parseList("(1,2,3)"), ["1", "2", "3"]);
  assert.deepEqual(parseList('("")'), [""]);
  // `sepBy1` with an element parser that can match empty accepts `()` as one
  // empty value; the adapter rejects empty arrays before they get here.
  assert.deepEqual(parseList("()"), [""]);
  assert.throws(() => parseList('("a,b"'), /unterminated|unexpected|trailing/);
  // An unquoted element may not contain a comma: that is exactly why the
  // adapter quotes reserved characters.
  assert.deepEqual(parseList("(a,b)"), ["a", "b"]);
});
