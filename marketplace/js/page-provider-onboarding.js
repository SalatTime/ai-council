import { boot, toast, setButtonLoading, checkedValues } from "./page-utils.js";
import {
  AVAILABILITY_OPTIONS,
  BUDGET_BANDS,
  CATEGORIES,
  COVERAGE_MODES,
  LANGUAGES,
  REGIONS,
  TEAM_SIZES,
  TIMELINES,
  getCapabilityLabel,
} from "./schemas.js";
import { validateProviderProfile } from "./validation.js";
import { alertBox, createEl, showErrors } from "./layout.js";

const { services, session } = await boot({ active: "provider-onboarding.html" });
const gate = document.getElementById("onboarding-gate");
const formWrap = document.getElementById("onboarding-form-wrap");
const form = document.getElementById("provider-form");
const result = document.getElementById("onboarding-result");
const progressBar = document.getElementById("provider-progress-bar");
const submitButton = document.getElementById("submit-provider");
let currentStep = 1;

const STEP_FIELDS = {
  1: ["name", "tagline", "description", "website"],
  2: ["categories", "capabilities"],
  3: ["budgetBands", "timelines", "availability", "teamSize", "foundedYear"],
  4: ["coverage", "regions", "languages"],
  5: ["contactEmail", "contactPhone", "consentTerms", "consentVerification", "honeypot"],
};

function option(value, label) {
  return createEl("option", { value, text: label });
}

function checkbox(container, { name, value, label, checked = false, max = 99 }) {
  const id = `${name}-${value}`;
  const input = createEl("input", { type: "checkbox", id, name, value });
  input.checked = checked;
  const node = createEl("label", { class: "choice", for: id }, [input, createEl("span", {}, [createEl("strong", { text: label })])]);
  container.append(node);
  return input;
}

function renderCategories(selected = []) {
  const container = document.getElementById("category-options");
  container.replaceChildren();
  for (const category of CATEGORIES) {
    checkbox(container, { name: "categories", value: category.id, label: category.label, checked: selected.includes(category.id) });
  }
  syncCategoryLimit();
}

function syncCategoryLimit() {
  const inputs = Array.from(form.querySelectorAll('input[name="categories"]'));
  const checked = inputs.filter((input) => input.checked).length;
  for (const input of inputs) {
    if (!input.checked) input.disabled = checked >= 3;
  }
}

function renderCapabilities(selected = []) {
  const container = document.getElementById("capability-options");
  container.replaceChildren();
  const categories = checkedValues(form, "categories");
  const capabilities = Array.from(new Set(categories.flatMap((id) => CATEGORIES.find((category) => category.id === id)?.capabilities || [])));
  if (!capabilities.length) {
    container.append(createEl("p", { class: "small muted", text: "Choose at least one category first." }));
    return;
  }
  for (const capability of capabilities) {
    checkbox(container, { name: "capabilities", value: capability, label: getCapabilityLabel(capability), checked: selected.includes(capability) });
  }
}

function renderSimple(containerId, name, items, selected = []) {
  const container = document.getElementById(containerId);
  container.replaceChildren();
  for (const item of items) {
    checkbox(container, { name, value: item.id, label: item.label, checked: selected.includes(item.id) });
  }
}

function populateSelects() {
  const availability = document.getElementById("availability");
  for (const item of AVAILABILITY_OPTIONS) {
    if (item.id === "not_available") continue;
    availability.append(option(item.id, item.label));
  }
  const teamSize = document.getElementById("teamSize");
  for (const item of TEAM_SIZES) teamSize.append(option(item.id, item.label));
}

function collect() {
  return {
    name: form.name.value,
    tagline: form.tagline.value,
    description: form.description.value,
    website: form.website.value,
    categories: checkedValues(form, "categories"),
    capabilities: checkedValues(form, "capabilities"),
    budgetBands: checkedValues(form, "budgetBands"),
    timelines: checkedValues(form, "timelines"),
    coverage: checkedValues(form, "coverage"),
    regions: checkedValues(form, "regions"),
    languages: checkedValues(form, "languages"),
    availability: form.availability.value,
    teamSize: form.teamSize.value,
    foundedYear: Number(form.foundedYear.value),
    contactEmail: form.contactEmail.value,
    contactPhone: form.contactPhone.value,
    consentTerms: form.consentTerms.checked,
    consentVerification: form.consentVerification.checked,
    honeypot: form.honeypot.value,
  };
}

function showStep(step) {
  currentStep = Math.min(Math.max(step, 1), 5);
  form.querySelectorAll(".wizard-step").forEach((node) => {
    const active = Number(node.dataset.providerStep) === currentStep;
    node.hidden = !active;
    node.classList.toggle("is-active", active);
  });
  document.querySelectorAll("[data-provider-step-target]").forEach((button) => {
    const target = Number(button.dataset.providerStepTarget);
    if (target === currentStep) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
    button.classList.toggle("is-done", target < currentStep);
  });
  progressBar.style.width = `${currentStep * 20}%`;
  window.scrollTo({ top: Math.max(0, formWrap.offsetTop - 90), behavior: "smooth" });
}

function validateStep(step) {
  const validation = validateProviderProfile(collect());
  const errors = validation.errors.filter((error) => (STEP_FIELDS[step] || []).includes(error.field));
  showErrors(errors, form);
  if (errors.length) {
    toast(errors[0].message);
    return false;
  }
  return true;
}

async function prefill() {
  try {
    const profile = await services.store.getMyProviderProfile();
    if (!profile) return;
    form.name.value = profile.name || "";
    form.tagline.value = profile.tagline || "";
    form.description.value = profile.description || "";
    form.website.value = profile.website || "";
    form.availability.value = profile.availability || "";
    form.teamSize.value = profile.teamSize || "";
    form.foundedYear.value = profile.foundedYear || "";
    form.contactEmail.value = profile.contactEmail || session?.email || "";
    form.contactPhone.value = profile.contactPhone || "";
    renderCategories(profile.categories || []);
    renderCapabilities(profile.capabilities || []);
    renderSimple("budget-options", "budgetBands", BUDGET_BANDS, profile.budgetBands || []);
    renderSimple("timeline-options", "timelines", TIMELINES, profile.timelines || []);
    renderSimple("coverage-options", "coverage", COVERAGE_MODES, profile.coverage || []);
    renderSimple("region-options", "regions", REGIONS, profile.regions || []);
    renderSimple("language-options", "languages", LANGUAGES, profile.languages || []);
  } catch (error) {
    console.warn("Could not prefill provider profile", error);
  }
}

function renderResult(profile) {
  formWrap.hidden = true;
  result.hidden = false;
  result.replaceChildren(
    createEl("span", { class: "badge badge-amber", text: "Pending verification" }),
    createEl("h2", { style: "font-size: 1.6rem; margin-top: 12px", text: "Profile saved privately." }),
    createEl("p", { class: "muted", style: "margin-top: 8px", text: "Your profile is not in the public directory yet. A reviewer must verify the business details first. This protects buyers from fake or misleading profiles." }),
    createEl("div", { class: "alert alert-info", style: "margin-top: 18px" }, [
      createEl("div", {}, [
        createEl("strong", { text: "What happens next" }),
        createEl("span", { text: "In a connected deployment, the protected moderation function reviews the profile. In the local demo, open the moderation preview from the admin page to verify it." }),
      ]),
    ]),
    createEl("div", { class: "row", style: "margin-top: 18px" }, [
      createEl("a", { class: "btn btn-primary", href: "provider-dashboard.html", text: "Open provider dashboard" }),
      createEl("a", { class: "btn btn-secondary", href: "admin.html", text: "Open moderation preview" }),
      createEl("a", { class: "btn btn-ghost", href: "providers.html", text: "View directory" }),
    ]),
    createEl("p", { class: "tiny muted", style: "margin-top: 16px", text: "Billing is disabled. No subscription or charge was created." }),
  );
  result.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function submitProfile() {
  const validation = validateProviderProfile(collect());
  if (!validation.ok) {
    showErrors(validation.errors, form);
    const first = validation.errors[0];
    const step = Object.entries(STEP_FIELDS).find(([, fields]) => fields.includes(first.field))?.[0];
    if (step) showStep(Number(step));
    toast(first.message);
    return;
  }
  setButtonLoading(submitButton, true, "Saving profile…");
  try {
    const response = await services.store.submitProviderProfile(collect());
    if (!response.ok) {
      showErrors(response.errors || [], form);
      toast(response.errors?.[0]?.message || "The profile could not be saved.");
      return;
    }
    renderResult(response.profile);
    toast("Profile saved privately. Verification is required before publication.");
  } catch (error) {
    console.error(error);
    toast("The profile could not be saved. Please try again.");
  } finally {
    setButtonLoading(submitButton, false);
  }
}

populateSelects();
document.getElementById("foundedYear").max = String(new Date().getFullYear());
renderCategories();
renderCapabilities();
renderSimple("budget-options", "budgetBands", BUDGET_BANDS);
renderSimple("timeline-options", "timelines", TIMELINES);
renderSimple("coverage-options", "coverage", COVERAGE_MODES);
renderSimple("region-options", "regions", REGIONS);
renderSimple("language-options", "languages", LANGUAGES);

if (!session) {
  gate.hidden = false;
  formWrap.hidden = true;
} else if (!["provider", "both"].includes(session.role)) {
  gate.hidden = false;
  formWrap.hidden = true;
  gate.querySelector("h2").textContent = "This page is for provider accounts.";
  gate.querySelector("p").textContent = "You are signed in as a buyer. Create a provider account or use the demo provider account to explore onboarding.";
} else {
  gate.hidden = true;
  formWrap.hidden = false;
  await prefill();
}

document.getElementById("demo-provider")?.addEventListener("click", async () => {
  const response = await services.store.startDemoSession("provider");
  if (response.ok) window.location.reload();
  else toast("The demo provider session could not be started.");
});

form.addEventListener("change", (event) => {
  if (event.target.name === "categories") {
    syncCategoryLimit();
    const selectedCapabilities = checkedValues(form, "capabilities");
    renderCapabilities(selectedCapabilities);
  }
});

document.querySelectorAll("[data-provider-next]").forEach((button) => {
  button.addEventListener("click", () => {
    if (!validateStep(currentStep)) return;
    showStep(currentStep + 1);
  });
});
document.querySelectorAll("[data-provider-back]").forEach((button) => {
  button.addEventListener("click", () => showStep(currentStep - 1));
});
document.querySelectorAll("[data-provider-step-target]").forEach((button) => {
  button.addEventListener("click", () => {
    const target = Number(button.dataset.providerStepTarget);
    if (target <= currentStep) showStep(target);
    else if (validateStep(currentStep)) showStep(target);
  });
});
form.addEventListener("submit", (event) => {
  event.preventDefault();
  submitProfile();
});
