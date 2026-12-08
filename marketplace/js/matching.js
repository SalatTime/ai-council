/**
 * Deterministic, explainable matching. No model calls, no randomness, no
 * network. The same brief and provider set always produce the same ordered
 * result, which makes the output auditable and testable.
 */
import {
  AVAILABILITY_OPTIONS,
  BUDGET_BANDS,
  BUDGET_BAND_IDS,
  DISCLAIMERS,
  LANGUAGES,
  TIMELINES,
  getBudgetBand,
  getCapabilityLabel,
  getCategory,
} from "./schemas.js";
import { ValidationError, validateBrief } from "./validation.js";

export const MATCHING_VERSION = "rules-v1";
export const MAX_MATCHES = 3;
export const DEFAULT_THRESHOLD = 45;

export const WEIGHTS = Object.freeze({
  capabilities: 30,
  budget: 20,
  timeline: 15,
  coverage: 15,
  language: 10,
  availability: 5,
  verification: 5,
});

const PUBLIC_PROVIDER_FIELDS = [
  "id",
  "slug",
  "name",
  "tagline",
  "description",
  "website",
  "categories",
  "capabilities",
  "budgetBands",
  "timelines",
  "coverage",
  "regions",
  "languages",
  "availability",
  "teamSize",
  "foundedYear",
  "verificationStatus",
  "verifiedAt",
  "publishedAt",
];

export function toPublicProvider(provider) {
  const source = provider && typeof provider === "object" ? provider : {};
  const result = {};
  for (const field of PUBLIC_PROVIDER_FIELDS) {
    if (source[field] !== undefined) result[field] = source[field];
  }
  return result;
}

function unique(values) {
  return Array.from(new Set(Array.isArray(values) ? values : []));
}

function budgetDistance(a, b) {
  const first = BUDGET_BANDS.find((band) => band.id === a);
  const second = BUDGET_BANDS.find((band) => band.id === b);
  if (!first || !second) return Number.POSITIVE_INFINITY;
  return Math.abs(first.order - second.order);
}

function timelineDistance(a, b) {
  const first = TIMELINES.find((item) => item.id === a);
  const second = TIMELINES.find((item) => item.id === b);
  if (!first || !second) return Number.POSITIVE_INFINITY;
  return Math.abs(first.order - second.order);
}

function availabilityRank(id) {
  const item = AVAILABILITY_OPTIONS.find((option) => option.id === id);
  return item ? item.order : 99;
}

function regionOverlaps(briefRegion, providerRegions) {
  const regions = unique(providerRegions);
  return regions.includes("global") || regions.includes(briefRegion) || briefRegion === "global";
}

function languageLabel(id) {
  return LANGUAGES.find((language) => language.id === id)?.label || id;
}

function coverageScore(brief, provider) {
  const modes = unique(provider.coverage);
  const regionOk = regionOverlaps(brief.region, provider.regions);
  const has = (mode) => modes.includes(mode);

  if (brief.coverage === "remote_global") {
    if (has("remote_global")) return { points: 15, reason: "Works remotely with clients worldwide." };
    if (has("remote_regional")) return { points: 6, reason: "Remote coverage is regional and may not reach your location.", uncertainty: "Confirm that the provider can work with your country." };
    return { points: 0, reason: "" };
  }

  if (brief.coverage === "remote_regional") {
    if (has("remote_global")) return { points: 15, reason: "Works remotely with clients in your region." };
    if (has("remote_regional") && regionOk) return { points: 15, reason: "Works remotely in your region." };
    if (has("hybrid") && regionOk) return { points: 10, reason: "Hybrid coverage includes your region." };
    return { points: 0, reason: "" };
  }

  if (brief.coverage === "hybrid") {
    if (has("hybrid") && regionOk) return { points: 15, reason: "Offers hybrid remote and onsite work in your region." };
    if (has("remote_global")) return { points: 12, reason: "Remote-first coverage is available; onsite time needs confirmation.", uncertainty: "Confirm whether any onsite work is possible." };
    if (has("remote_regional") && regionOk) return { points: 8, reason: "Remote coverage in your region; onsite time is not listed.", uncertainty: "Confirm onsite availability." };
    if (has("onsite_local") && regionOk) return { points: 5, reason: "Onsite coverage in your region; remote collaboration is not listed.", uncertainty: "Confirm remote collaboration." };
    return { points: 0, reason: "" };
  }

  if (brief.coverage === "onsite_local") {
    if (has("onsite_local") && regionOk) return { points: 15, reason: "Offers onsite work in your region." };
    if (has("hybrid") && regionOk) return { points: 8, reason: "Hybrid coverage can include onsite work in your region." };
    return { points: 0, reason: "" };
  }

  return { points: 0, reason: "" };
}

export function scoreProvider(brief, provider) {
  if (!provider || typeof provider !== "object") return null;
  if (provider.verificationStatus !== "verified") return null;
  if (!Array.isArray(provider.categories) || !provider.categories.includes(brief.category)) return null;

  const requested = unique(brief.capabilities);
  const offered = unique(provider.capabilities);
  const overlap = requested.filter((capability) => offered.includes(capability));
  if (overlap.length === 0) return null;

  const categoryDef = getCategory(brief.category);
  const categoryLabel = categoryDef ? categoryDef.label : brief.category;
  const reasons = [`Category match: ${categoryLabel}.`];
  const uncertainties = [];

  const capabilityRatio = overlap.length / requested.length;
  const capabilityPoints = Math.round(capabilityRatio * WEIGHTS.capabilities);
  if (capabilityRatio === 1) {
    reasons.push(`Covers all ${requested.length} requested capabilities: ${overlap.map(getCapabilityLabel).join(", ")}.`);
  } else {
    reasons.push(`Covers ${overlap.length} of ${requested.length} requested capabilities: ${overlap.map(getCapabilityLabel).join(", ")}.`);
    const missing = requested.filter((capability) => !offered.includes(capability));
    if (missing.length) uncertainties.push(`Not listed for: ${missing.map(getCapabilityLabel).join(", ")}.`);
  }

  let budgetPoints = 0;
  let budgetReason = "";
  const supportedBands = unique(provider.budgetBands).filter((id) => BUDGET_BAND_IDS.includes(id));
  if (supportedBands.includes(brief.budgetBand)) {
    budgetPoints = WEIGHTS.budget;
    budgetReason = `Works within your ${getBudgetBand(brief.budgetBand)?.label || brief.budgetBand} budget band.`;
  } else {
    const nearest = supportedBands.reduce(
      (best, id) => (budgetDistance(id, brief.budgetBand) < budgetDistance(best, brief.budgetBand) ? id : best),
      supportedBands[0],
    );
    if (nearest && budgetDistance(nearest, brief.budgetBand) === 1) {
      budgetPoints = Math.round(WEIGHTS.budget * 0.6);
      budgetReason = `Budget bands are adjacent (${getBudgetBand(nearest)?.shortLabel || nearest}); confirm pricing.`;
      uncertainties.push("The provider's usual budget band is adjacent to yours; confirm the commercial fit.");
    }
  }
  if (budgetReason) reasons.push(budgetReason);

  let timelinePoints = 0;
  let timelineReason = "";
  const timelines = unique(provider.timelines);
  if (timelines.includes(brief.timeline)) {
    timelinePoints = WEIGHTS.timeline;
    timelineReason = `Can deliver in your ${TIMELINES.find((item) => item.id === brief.timeline)?.label || brief.timeline} window.`;
  } else if (timelines.includes("flexible")) {
    timelinePoints = Math.round(WEIGHTS.timeline * 0.67);
    timelineReason = "Works on a flexible timeline that can fit your window.";
    uncertainties.push("Confirm the delivery date against the provider's current schedule.");
  } else {
    const nearest = timelines.reduce(
      (best, id) => (timelineDistance(id, brief.timeline) < timelineDistance(best, brief.timeline) ? id : best),
      timelines[0],
    );
    if (nearest && timelineDistance(nearest, brief.timeline) === 1) {
      timelinePoints = Math.round(WEIGHTS.timeline * 0.53);
      timelineReason = "Delivery windows are adjacent; the date may need negotiation.";
      uncertainties.push("Delivery windows are adjacent; confirm a realistic start and finish date.");
    }
  }
  if (timelineReason) reasons.push(timelineReason);

  const coverage = coverageScore(brief, provider);
  if (coverage.reason) reasons.push(coverage.reason);
  if (coverage.uncertainty) uncertainties.push(coverage.uncertainty);

  let languagePoints = 0;
  if (unique(provider.languages).includes(brief.language)) {
    languagePoints = WEIGHTS.language;
    reasons.push(`Works in ${languageLabel(brief.language)}.`);
  } else if (unique(provider.languages).includes("en")) {
    languagePoints = Math.round(WEIGHTS.language * 0.4);
    reasons.push(`Does not list ${languageLabel(brief.language)}; English is available.`);
    uncertainties.push("The provider does not list your preferred language.");
  }

  let availabilityPoints = 0;
  const providerAvailability = availabilityRank(provider.availability);
  const buyerAvailability = availabilityRank(brief.availability);
  if (providerAvailability <= buyerAvailability) {
    availabilityPoints = WEIGHTS.availability;
    const label = AVAILABILITY_OPTIONS.find((option) => option.id === provider.availability)?.label || provider.availability;
    reasons.push(`Available ${label.toLowerCase()}.`);
  } else {
    uncertainties.push("The provider's stated availability is later than your requested start.");
  }

  let verificationPoints = 0;
  if (provider.verificationStatus === "verified") {
    verificationPoints = WEIGHTS.verification;
    reasons.push("Profile is verified by MatchBrief.");
  }

  const breakdown = {
    capabilities: capabilityPoints,
    budget: budgetPoints,
    timeline: timelinePoints,
    coverage: coverage.points,
    language: languagePoints,
    availability: availabilityPoints,
    verification: verificationPoints,
  };
  const score = Object.values(breakdown).reduce((sum, value) => sum + value, 0);

  return {
    providerId: provider.id,
    provider: toPublicProvider(provider),
    score,
    breakdown,
    reasons,
    uncertainties,
  };
}

export function matchProviders(briefInput, providers, options = {}) {
  const validation = validateBrief(briefInput);
  if (!validation.ok) throw new ValidationError(validation.errors, "The brief is not valid.");
  const brief = validation.value;
  const limit = Math.min(Math.max(Number(options.limit) || MAX_MATCHES, 1), MAX_MATCHES);
  const threshold = Number.isFinite(Number(options.threshold)) ? Number(options.threshold) : DEFAULT_THRESHOLD;
  const list = Array.isArray(providers) ? providers : [];

  const scored = [];
  for (const provider of list) {
    const result = scoreProvider(brief, provider);
    if (result && result.score >= threshold) scored.push(result);
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.providerId < b.providerId) return -1;
    if (a.providerId > b.providerId) return 1;
    return 0;
  });

  const matches = scored.slice(0, limit);
  return {
    brief,
    matches,
    meta: {
      matchingVersion: MATCHING_VERSION,
      threshold,
      limit,
      evaluated: list.length,
      eligible: scored.length,
      returned: matches.length,
      disclaimer: DISCLAIMERS.estimates,
    },
  };
}

/**
 * Summary line for a match result. The Neon RPC returns a smaller meta object
 * than the local scorer, so a missing `eligible` falls back to `returned`
 * instead of rendering "undefined".
 */
export function matchSummaryText(meta = {}) {
  const version = meta.matchingVersion || MATCHING_VERSION;
  const threshold = Number.isFinite(Number(meta.threshold)) ? meta.threshold : DEFAULT_THRESHOLD;
  const returned = Number.isFinite(Number(meta.returned)) ? meta.returned : 0;
  const eligible = Number.isFinite(Number(meta.eligible)) ? meta.eligible : returned;
  return `Matching ${version} · threshold ${threshold} · ${returned} of ${eligible} eligible providers shown.`;
}
