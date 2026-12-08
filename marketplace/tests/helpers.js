import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import { createDemoStore, createMemoryStorage } from "../js/store.js";

const seedUrl = new URL("../data/providers.seed.json", import.meta.url);
export const seed = JSON.parse(await readFile(seedUrl, "utf8"));

export const validBrief = {
  category: "web_development",
  capabilities: ["frontend_development", "accessibility", "api_integration"],
  budgetBand: "15k_50k",
  timeline: "1_2m",
  coverage: "remote_global",
  region: "global",
  language: "en",
  availability: "2_4w",
  projectTitle: "Accessible marketing site rebuild",
  projectSummary:
    "We need a fast, accessible marketing site with a content platform and a product-data API integration. The current site is hard to edit and fails accessibility checks.",
  companyName: "Example Buyer Ltd",
  website: "https://buyer.example",
  notes: "Procurement requires a short discovery phase.",
};

export const validContact = {
  contactName: "Alex Buyer",
  contactEmail: "alex@buyer.example",
  contactPhone: "+1 555 010 2030",
  contactRole: "Head of Operations",
  companyName: "Example Buyer Ltd",
};

export const validConsent = {
  consentContactShare: true,
  consentPrivacy: true,
  consentTerms: true,
  honeypot: "",
};

export const validSubmission = {
  brief: validBrief,
  contact: validContact,
  ...validConsent,
};

export const validProvider = {
  name: "Test Studio",
  tagline: "Accessible web engineering for global teams.",
  description:
    "Test Studio is a fictional provider used in automated tests. It builds accessible web products, integrates content platforms and documents the handover for internal teams.",
  website: "https://test-studio.example",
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
  contactEmail: "hello@test-studio.example",
  contactPhone: "+44 20 0000 0000",
  consentTerms: true,
  consentVerification: true,
  honeypot: "",
};

let counter = 0;
export function fixedIdFactory(prefix) {
  counter += 1;
  return `${prefix}_${String(counter).padStart(4, "0")}`;
}

export function createStore({ now = () => Date.parse("2026-12-08T10:00:00.000Z") } = {}) {
  return createDemoStore({
    seedProviders: seed.providers,
    storage: createMemoryStorage(),
    now,
    cryptoImpl: globalThis.crypto?.subtle ? globalThis.crypto : webcrypto,
    idFactory: fixedIdFactory,
  });
}

export async function buyerStore() {
  const store = createStore();
  const result = await store.startDemoSession("buyer");
  if (!result.ok) throw new Error("buyer demo session failed");
  return store;
}

export async function providerStore() {
  const store = createStore();
  const result = await store.startDemoSession("provider");
  if (!result.ok) throw new Error("provider demo session failed");
  return store;
}

export function seedProvider(id) {
  return seed.providers.find((provider) => provider.id === id);
}

export { createMemoryStorage };
