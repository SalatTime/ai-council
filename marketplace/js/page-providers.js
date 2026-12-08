import { boot, toast } from "./page-utils.js";
import {
  AVAILABILITY_OPTIONS,
  CATEGORIES,
  COVERAGE_MODES,
  LANGUAGES,
  REGIONS,
  getCapabilityLabel,
} from "./schemas.js";
import { createEl, debounce, emptyState } from "./layout.js";

const { services } = await boot({ active: "providers.html" });
const form = document.getElementById("provider-filters");
const grid = document.getElementById("provider-grid");
const count = document.getElementById("provider-count");
const empty = document.getElementById("provider-empty");

function option(value, label) {
  const node = document.createElement("option");
  node.value = value;
  node.textContent = label;
  return node;
}

function populate() {
  for (const item of CATEGORIES) document.getElementById("filter-category").append(option(item.id, item.label));
  for (const item of REGIONS) document.getElementById("filter-region").append(option(item.id, item.label));
  for (const item of LANGUAGES) document.getElementById("filter-language").append(option(item.id, item.label));
  for (const item of COVERAGE_MODES) document.getElementById("filter-coverage").append(option(item.id, item.label));
  for (const item of AVAILABILITY_OPTIONS) {
    if (item.id === "not_available") continue;
    document.getElementById("filter-availability").append(option(item.id, item.label));
  }
}

function label(list, id) {
  return list.find((item) => item.id === id)?.label || id;
}

function providerCard(provider) {
  const categoryChips = (provider.categories || []).map((id) => createEl("span", { class: "chip chip-teal", text: label(CATEGORIES, id) }));
  const capabilityChips = (provider.capabilities || []).slice(0, 4).map((id) => createEl("span", { class: "chip", text: getCapabilityLabel(id) }));
  return createEl("article", { class: "card card-hover provider-card" }, [
    createEl("div", { class: "row-between" }, [
      createEl("a", { href: `provider.html?slug=${encodeURIComponent(provider.slug)}`, style: "text-decoration:none" }, [
        createEl("h3", { text: provider.name }),
      ]),
      createEl("span", { class: "badge badge-teal", text: "Verified" }),
    ]),
    createEl("p", { text: provider.tagline || "" }),
    createEl("div", { class: "chip-row" }, categoryChips),
    createEl("div", { class: "chip-row" }, capabilityChips),
    createEl("div", { class: "meta-row" }, [
      createEl("span", { text: `Regions: ${(provider.regions || []).map((id) => label(REGIONS, id)).join(", ")}` }),
      createEl("span", { text: `Languages: ${(provider.languages || []).map((id) => label(LANGUAGES, id)).join(", ")}` }),
    ]),
    createEl("div", { class: "row-between", style: "margin-top:auto; padding-top:8px" }, [
      createEl("span", { class: "tiny muted", text: `Available: ${label(AVAILABILITY_OPTIONS, provider.availability)}` }),
      createEl("a", { class: "btn btn-secondary btn-sm", href: `provider.html?slug=${encodeURIComponent(provider.slug)}`, text: "View profile" }),
    ]),
  ]);
}

async function render() {
  const filters = {
    search: form.q.value.trim(),
    category: form.category.value,
    region: form.region.value,
    language: form.language.value,
    coverage: form.coverage.value,
    availability: form.availability.value,
  };
  grid.replaceChildren();
  count.textContent = "Loading providers…";
  try {
    const providers = await services.store.listProviderDirectory(filters);
    grid.replaceChildren(...providers.map(providerCard));
    count.textContent = `${providers.length} verified provider${providers.length === 1 ? "" : "s"} shown`;
    empty.hidden = providers.length !== 0;
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries(filters)) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    window.history.replaceState(null, "", url);
  } catch (error) {
    console.error(error);
    count.textContent = "Providers could not be loaded.";
    grid.append(emptyState({
      title: "The directory is unavailable.",
      message: "The provider directory could not be loaded. Please try again later or submit a brief.",
      actionHref: "buyer-request.html",
      actionLabel: "Submit a brief",
    }));
  }
}

populate();
const params = new URLSearchParams(window.location.search);
if (params.get("q")) form.q.value = params.get("q");
if (params.get("category")) form.category.value = params.get("category");
if (params.get("region")) form.region.value = params.get("region");
if (params.get("language")) form.language.value = params.get("language");
if (params.get("coverage")) form.coverage.value = params.get("coverage");
if (params.get("availability")) form.availability.value = params.get("availability");

form.addEventListener("submit", (event) => event.preventDefault());
form.addEventListener("change", render);
form.q.addEventListener("input", debounce(render, 220));
document.getElementById("reset-filters").addEventListener("click", () => {
  window.setTimeout(render, 0);
});
render();
