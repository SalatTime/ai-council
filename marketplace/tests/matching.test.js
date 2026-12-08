import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_THRESHOLD, MAX_MATCHES, matchProviders, scoreProvider, toPublicProvider, WEIGHTS } from "../js/matching.js";
import { ValidationError } from "../js/validation.js";
import { seed, validBrief } from "./helpers.js";

function provider(overrides = {}) {
  return {
    id: "prov_test",
    slug: "test-studio",
    name: "Test Studio",
    tagline: "Test provider",
    description: "A provider used for matching tests.",
    website: "https://test.example",
    categories: ["web_development"],
    capabilities: ["frontend_development", "accessibility", "api_integration"],
    budgetBands: ["15k_50k"],
    timelines: ["1_2m"],
    coverage: ["remote_global"],
    regions: ["global"],
    languages: ["en"],
    availability: "2_4w",
    teamSize: "2_10",
    foundedYear: 2020,
    verificationStatus: "verified",
    ...overrides,
  };
}

test("matching returns at most three providers and a deterministic order", () => {
  const result = matchProviders(validBrief, seed.providers);
  assert.ok(result.matches.length <= MAX_MATCHES);
  assert.equal(result.meta.limit, MAX_MATCHES);
  const names = result.matches.map((match) => match.provider.name);
  const reversed = matchProviders(validBrief, [...seed.providers].reverse());
  assert.deepEqual(reversed.matches.map((match) => match.provider.name), names);
  assert.deepEqual(reversed.matches.map((match) => match.score), result.matches.map((match) => match.score));
});

test("matching is stable when providers are shuffled", () => {
  const shuffled = [...seed.providers].sort(() => 0.5 - Math.random());
  const first = matchProviders(validBrief, seed.providers);
  const second = matchProviders(validBrief, shuffled);
  assert.deepEqual(second.matches.map((match) => match.providerId), first.matches.map((match) => match.providerId));
});

test("category is a hard gate", () => {
  const mobile = provider({ id: "prov_mobile", categories: ["mobile_apps"], capabilities: ["ios_development"] });
  assert.equal(scoreProvider(validBrief, mobile), null);
  assert.equal(matchProviders(validBrief, [mobile]).matches.length, 0);
});

test("a provider must share at least one requested capability", () => {
  const noOverlap = provider({ capabilities: ["cms_build"] });
  assert.equal(scoreProvider(validBrief, noOverlap), null);
});

test("only verified providers are matched", () => {
  const pending = provider({ verificationStatus: "pending" });
  const suspended = provider({ verificationStatus: "suspended" });
  assert.equal(scoreProvider(validBrief, pending), null);
  assert.equal(scoreProvider(validBrief, suspended), null);
});

test("score breakdown adds up to the total and stays within 0–100", () => {
  const scored = scoreProvider(validBrief, provider());
  const sum = Object.values(scored.breakdown).reduce((total, value) => total + value, 0);
  assert.equal(scored.score, sum);
  assert.ok(scored.score >= 0 && scored.score <= 100);
  assert.equal(scored.breakdown.capabilities, WEIGHTS.capabilities);
  assert.equal(scored.breakdown.verification, WEIGHTS.verification);
});

test("exact budget band earns full points; adjacent band earns partial credit", () => {
  const exact = scoreProvider(validBrief, provider({ budgetBands: ["15k_50k"] }));
  const adjacent = scoreProvider(validBrief, provider({ budgetBands: ["5k_15k"] }));
  const distant = scoreProvider(validBrief, provider({ budgetBands: ["100k_plus"] }));
  assert.equal(exact.breakdown.budget, 20);
  assert.equal(adjacent.breakdown.budget, 12);
  assert.equal(distant.breakdown.budget, 0);
  assert.ok(adjacent.uncertainties.some((item) => /budget/i.test(item)));
});

test("timeline exact, flexible and adjacent windows are scored differently", () => {
  const exact = scoreProvider(validBrief, provider({ timelines: ["1_2m"] }));
  const flexible = scoreProvider(validBrief, provider({ timelines: ["flexible"] }));
  const adjacent = scoreProvider(validBrief, provider({ timelines: ["2_4m"] }));
  assert.equal(exact.breakdown.timeline, 15);
  assert.equal(flexible.breakdown.timeline, 10);
  assert.equal(adjacent.breakdown.timeline, 8);
});

test("coverage is checked against the buyer's mode and region", () => {
  const global = scoreProvider(validBrief, provider({ coverage: ["remote_global"] }));
  const regional = scoreProvider(validBrief, provider({ coverage: ["remote_regional"] }));
  assert.equal(global.breakdown.coverage, 15);
  assert.equal(regional.breakdown.coverage, 6);
  const onsite = scoreProvider(
    { ...validBrief, coverage: "onsite_local", region: "europe" },
    provider({ coverage: ["onsite_local"], regions: ["europe"] }),
  );
  assert.equal(onsite.breakdown.coverage, 15);
  const wrongRegion = scoreProvider(
    { ...validBrief, coverage: "onsite_local", region: "apac" },
    provider({ coverage: ["onsite_local"], regions: ["europe"] }),
  );
  assert.equal(wrongRegion.breakdown.coverage, 0);
});

test("language fallback is visible as a trade-off", () => {
  const exact = scoreProvider({ ...validBrief, language: "fr" }, provider({ languages: ["fr"] }));
  const fallback = scoreProvider({ ...validBrief, language: "fr" }, provider({ languages: ["en"] }));
  assert.equal(exact.breakdown.language, 10);
  assert.equal(fallback.breakdown.language, 4);
  assert.ok(fallback.uncertainties.some((item) => /language/i.test(item)));
});

test("a provider that starts later than requested loses availability points", () => {
  const scored = scoreProvider(validBrief, provider({ availability: "1_3m" }));
  assert.equal(scored.breakdown.availability, 0);
  assert.ok(scored.uncertainties.some((item) => /availability/i.test(item)));
});

test("a provider available sooner than requested still earns availability points", () => {
  const scored = scoreProvider(validBrief, provider({ availability: "immediate" }));
  assert.equal(scored.breakdown.availability, 5);
});

test("reasons explain the match and uncertainties explain the gaps", () => {
  const scored = scoreProvider(validBrief, provider({ capabilities: ["frontend_development"], budgetBands: ["5k_15k"], languages: ["en"] }));
  assert.ok(scored.reasons.length >= 2);
  assert.ok(scored.reasons.some((reason) => /Category match/i.test(reason)));
  assert.ok(scored.reasons.some((reason) => /Covers 1 of 3/i.test(reason)));
  assert.ok(scored.uncertainties.length >= 1);
});

test("tie-break is stable by provider id", () => {
  const a = provider({ id: "prov_a", name: "A" });
  const b = provider({ id: "prov_b", name: "B" });
  const result = matchProviders(validBrief, [b, a]);
  assert.deepEqual(result.matches.map((match) => match.providerId), ["prov_a", "prov_b"]);
});

test("threshold filters low-relevance providers", () => {
  const weak = provider({
    capabilities: ["cms_build"],
    budgetBands: ["100k_plus"],
    timelines: ["flexible"],
    coverage: ["remote_regional"],
    languages: ["en"],
    availability: "1_3m",
  });
  const result = matchProviders(validBrief, [weak], { threshold: DEFAULT_THRESHOLD });
  assert.equal(result.matches.length, 0);
  assert.equal(result.meta.eligible, 0);
});

test("empty provider list returns an empty result, not an error", () => {
  const result = matchProviders(validBrief, []);
  assert.deepEqual(result.matches, []);
  assert.equal(result.meta.returned, 0);
});

test("invalid brief throws a ValidationError with field errors", () => {
  assert.throws(() => matchProviders({ ...validBrief, category: "not_a_category" }, seed.providers), (error) => {
    assert.ok(error instanceof ValidationError);
    assert.ok(error.errors.some((item) => item.field === "category"));
    return true;
  });
});

test("public provider projection never includes contact or owner fields", () => {
  const publicProvider = toPublicProvider({
    ...provider(),
    providerUserId: "user_123",
    ownerUserId: "user_123",
    contactEmail: "private@example.com",
    contactPhone: "+1 555 010 0000",
  });
  assert.equal(publicProvider.providerUserId, undefined);
  assert.equal(publicProvider.ownerUserId, undefined);
  assert.equal(publicProvider.contactEmail, undefined);
  assert.equal(publicProvider.contactPhone, undefined);
  assert.equal(publicProvider.name, "Test Studio");
});

test("match results never leak contact details", () => {
  const result = matchProviders(validBrief, [{ ...provider(), contactEmail: "private@example.com" }]);
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /private@example\.com/);
  assert.doesNotMatch(serialized, /contactEmail/);
});
