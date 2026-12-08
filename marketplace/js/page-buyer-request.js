import { boot, toast, setButtonLoading, formDataToObject, checkedValues, refreshSessionUI } from "./page-utils.js";
import {
  AVAILABILITY_OPTIONS,
  BUDGET_BANDS,
  CATEGORIES,
  COVERAGE_MODES,
  LANGUAGES,
  REGIONS,
  TIMELINES,
  getBudgetBand,
  getCapabilityLabel,
} from "./schemas.js";
import { matchSummaryText } from "./matching.js";
import {
  validateBrief,
  validateBuyerSubmission,
  validateConsent,
  validateContact,
} from "./validation.js";
import {
  alertBox,
  createEl,
  emptyState,
  fieldError,
  formatDate,
  openModal,
  showErrors,
} from "./layout.js";

const DRAFT_KEY = "matchbrief.brief.draft.v1";
const STEP_FIELDS = {
  1: ["category", "capabilities", "projectTitle", "projectSummary"],
  2: ["budgetBand", "timeline", "availability"],
  3: ["coverage", "region", "language", "website", "notes"],
  4: ["contactName", "contactEmail", "contactPhone", "contactRole", "companyName", "consentContactShare", "consentPrivacy", "consentTerms", "honeypot"],
};

const { services, session: initialSession } = await boot({ active: "buyer-request.html" });
let session = initialSession;
const form = document.getElementById("brief-form");
const wizard = document.getElementById("brief-wizard");
const resultSection = document.getElementById("matches-result");
const matchesList = document.getElementById("matches-list");
const alertRegion = document.getElementById("wizard-alert");
const progressBar = document.getElementById("wizard-progress-bar");
const summaryCount = document.getElementById("summary-count");
const summaryNode = document.getElementById("brief-summary");
const submitButton = document.getElementById("submit-brief");
let currentStep = 1;

function option(value, label) {
  const node = document.createElement("option");
  node.value = value;
  node.textContent = label;
  return node;
}

function populateSelects() {
  const category = document.getElementById("category");
  for (const item of CATEGORIES) category.append(option(item.id, item.label));
  const budget = document.getElementById("budgetBand");
  for (const item of BUDGET_BANDS) budget.append(option(item.id, item.label));
  const timeline = document.getElementById("timeline");
  for (const item of TIMELINES) timeline.append(option(item.id, item.label));
  const availability = document.getElementById("availability");
  for (const item of AVAILABILITY_OPTIONS) {
    if (item.id === "not_available") continue;
    availability.append(option(item.id, item.label));
  }
  const coverage = document.getElementById("coverage");
  for (const item of COVERAGE_MODES) coverage.append(option(item.id, item.label));
  const region = document.getElementById("region");
  for (const item of REGIONS) region.append(option(item.id, item.label));
  const language = document.getElementById("language");
  for (const item of LANGUAGES) language.append(option(item.id, item.label));
}

function renderCapabilities() {
  const categoryId = form.category.value;
  const container = document.getElementById("capability-list");
  container.replaceChildren();
  const category = CATEGORIES.find((item) => item.id === categoryId);
  if (!category) {
    container.append(createEl("p", { class: "small muted", text: "Choose a category first." }));
    return;
  }
  for (const capability of category.capabilities) {
    const id = `cap-${capability}`;
    const label = createEl("label", { class: "choice", for: id }, [
      createEl("input", { type: "checkbox", id, name: "capabilities", value: capability }),
      createEl("span", {}, [createEl("strong", { text: getCapabilityLabel(capability) })]),
    ]);
    container.append(label);
  }
}

function collectBrief() {
  return {
    category: form.category.value,
    capabilities: checkedValues(form, "capabilities"),
    budgetBand: form.budgetBand.value,
    timeline: form.timeline.value,
    coverage: form.coverage.value,
    region: form.region.value,
    language: form.language.value,
    availability: form.availability.value,
    projectTitle: form.projectTitle.value,
    projectSummary: form.projectSummary.value,
    companyName: form.companyName.value,
    website: form.website.value,
    notes: form.notes.value,
  };
}

function collectContact() {
  return {
    contactName: form.contactName.value,
    contactEmail: form.contactEmail.value,
    contactPhone: form.contactPhone.value,
    contactRole: form.contactRole.value,
    companyName: form.companyName.value,
  };
}

function collectConsent() {
  return {
    consentContactShare: form.consentContactShare.checked,
    consentPrivacy: form.consentPrivacy.checked,
    consentTerms: form.consentTerms.checked,
    honeypot: form.companyWebsite.value,
  };
}

function errorsForStep(errors, step) {
  const fields = STEP_FIELDS[step] || [];
  return errors.filter((error) => fields.includes(error.field));
}

function validateStep(step) {
  let errors = [];
  if (step === 1 || step === 2 || step === 3) {
    const result = validateBrief(collectBrief());
    errors = result.errors.filter((error) => STEP_FIELDS[step].includes(error.field));
  }
  if (step === 4) {
    const contact = validateContact(collectContact());
    const consent = validateConsent(collectConsent());
    errors = [...contact.errors, ...consent.errors];
  }
  showErrors(errors, form);
  if (errors.length) {
    toast(errors[0].message);
    return false;
  }
  return true;
}

function showStep(step) {
  currentStep = Math.min(Math.max(step, 1), 5);
  if (currentStep === 5) {
    form.hidden = true;
    resultSection.hidden = false;
  } else {
    form.hidden = false;
    resultSection.hidden = true;
    form.querySelectorAll(".wizard-step").forEach((node) => {
      const active = Number(node.dataset.step) === currentStep;
      node.hidden = !active;
      node.classList.toggle("is-active", active);
    });
  }
  document.querySelectorAll("[data-step-target]").forEach((button) => {
    const target = Number(button.dataset.stepTarget);
    if (target === currentStep) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
    button.classList.toggle("is-done", target < currentStep);
  });
  progressBar.style.width = `${Math.min(currentStep, 5) * 20}%`;
  if (currentStep === 4) renderSummary();
  const heading = form.querySelector(`.wizard-step[data-step="${currentStep}"] h2`);
  if (heading) {
    heading.setAttribute("tabindex", "-1");
    heading.focus();
  }
  window.scrollTo({ top: Math.max(0, wizard.offsetTop - 90), behavior: "smooth" });
}

function renderSummary() {
  const brief = collectBrief();
  const rows = [
    ["Category", CATEGORIES.find((item) => item.id === brief.category)?.label || "—"],
    ["Capabilities", brief.capabilities.map(getCapabilityLabel).join(", ") || "—"],
    ["Budget", getBudgetBand(brief.budgetBand)?.label || "—"],
    ["Timeline", TIMELINES.find((item) => item.id === brief.timeline)?.label || "—"],
    ["Coverage", COVERAGE_MODES.find((item) => item.id === brief.coverage)?.label || "—"],
    ["Region", REGIONS.find((item) => item.id === brief.region)?.label || "—"],
    ["Language", LANGUAGES.find((item) => item.id === brief.language)?.label || "—"],
    ["Start", AVAILABILITY_OPTIONS.find((item) => item.id === brief.availability)?.label || "—"],
    ["Project", brief.projectTitle || "—"],
  ];
  summaryNode.replaceChildren();
  const list = createEl("dl", { style: "display:grid; gap:8px; margin:0" });
  for (const [label, value] of rows) {
    list.append(createEl("div", { style: "display:grid; grid-template-columns: 120px 1fr; gap:10px" }, [
      createEl("dt", { class: "tiny muted", text: label }),
      createEl("dd", { style: "margin:0; font-size:13px", text: value }),
    ]));
  }
  summaryNode.append(list);
}

function saveDraft() {
  try {
    const brief = collectBrief();
    const safe = { ...brief, companyName: "", website: "", notes: "" };
    window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(safe));
  } catch {
    // Draft saving is a convenience, not a requirement.
  }
}

function restoreDraft() {
  try {
    const raw = window.sessionStorage.getItem(DRAFT_KEY);
    if (!raw) return;
    const draft = JSON.parse(raw);
    for (const key of ["category", "budgetBand", "timeline", "coverage", "region", "language", "availability", "projectTitle", "projectSummary"]) {
      if (draft[key] && form[key]) form[key].value = draft[key];
    }
    renderCapabilities();
    if (Array.isArray(draft.capabilities)) {
      form.querySelectorAll('input[name="capabilities"]').forEach((input) => {
        input.checked = draft.capabilities.includes(input.value);
      });
    }
  } catch {
    // Ignore malformed drafts.
  }
}

function scoreBar(label, value, max) {
  const percent = Math.max(0, Math.min(100, Math.round((value / max) * 100)));
  return createEl("div", { class: "score-bar" }, [
    createEl("span", { text: label }),
    createEl("i", {}, [createEl("span", { style: `width:${percent}%` })]),
    createEl("span", { text: String(value) }),
  ]);
}

function renderMatches(matches, meta) {
  matchesList.replaceChildren();
  if (!matches.length) {
    matchesList.append(emptyState({
      title: "No verified provider matched this brief yet.",
      message: "Try widening the budget band, timeline or coverage. You can also browse the directory and submit a revised brief later.",
      actionHref: "providers.html",
      actionLabel: "Browse the provider directory",
    }));
  }
  for (const match of matches) {
    const provider = match.provider;
    const card = createEl("article", { class: "result-card" });
    const head = createEl("div", { class: "result-head" }, [
      createEl("div", { class: "score-ring", style: `--score:${match.score}` }, [createEl("b", { text: String(match.score) })]),
      createEl("div", { style: "min-width:0; flex:1" }, [
        createEl("div", { class: "row", style: "gap:8px" }, [
          createEl("h3", { text: provider.name }),
          createEl("span", { class: "badge badge-teal", text: "Verified" }),
        ]),
        createEl("p", { class: "muted small", text: provider.tagline || "" }),
        createEl("div", { class: "chip-row", style: "margin-top:8px" }, (provider.capabilities || []).slice(0, 5).map((id) => createEl("span", { class: "chip", text: getCapabilityLabel(id) }))),
      ]),
    ]);
    const reasons = createEl("ul", { class: "reason-list" }, match.reasons.map((reason) => createEl("li", { text: reason })));
    const uncertainties = match.uncertainties?.length
      ? createEl("ul", { class: "reason-list uncertainty-list" }, match.uncertainties.map((item) => createEl("li", { text: item })))
      : null;
    const bars = createEl("div", { class: "score-bars" }, [
      scoreBar("Capabilities", match.breakdown.capabilities, 30),
      scoreBar("Budget", match.breakdown.budget, 20),
      scoreBar("Timeline", match.breakdown.timeline, 15),
      scoreBar("Coverage", match.breakdown.coverage, 15),
      scoreBar("Language", match.breakdown.language, 10),
      scoreBar("Availability", match.breakdown.availability, 5),
      scoreBar("Verified", match.breakdown.verification, 5),
    ]);
    [head, reasons, uncertainties, bars, createEl("div", { class: "row", style: "margin-top:16px" }, [
      createEl("a", { class: "btn btn-secondary btn-sm", href: `provider.html?slug=${encodeURIComponent(provider.slug)}`, text: "View profile" }),
      createEl("span", { class: "tiny muted", text: "Contact locked until you approve an intro." }),
    ])].forEach((child) => { if (child) card.append(child); });
    matchesList.append(card);
  }
  const metaLine = createEl("p", { class: "tiny muted", text: matchSummaryText(meta) });
  matchesList.append(metaLine);
  form.hidden = true;
  resultSection.hidden = false;
  currentStep = 5;
  document.querySelectorAll("[data-step-target]").forEach((button) => {
    const target = Number(button.dataset.stepTarget);
    button.classList.toggle("is-done", target < 5);
    if (target === 5) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  });
  progressBar.style.width = "100%";
  resultSection.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function ensureSession() {
  if (session) return true;
  return new Promise((resolve) => {
    openModal({
      title: "Sign in to submit your brief",
      description: "A buyer account is required so you can review matches, approve intros and control your contact details. You can explore the full flow in the local demo sandbox without creating a real account.",
      actions: [
        { label: "Sign in", className: "btn btn-secondary", onClick: () => { window.location.href = "sign-in.html?next=buyer-request.html"; } },
        { label: "Create account", className: "btn btn-primary", onClick: () => { window.location.href = "sign-up.html?role=buyer&next=buyer-request.html"; } },
        // The demo sandbox only exists when no backend is configured; offering
        // it in Neon mode would be a dead button.
        ...(services.mode === "demo"
          ? [{
            label: "Use demo buyer",
            className: "btn btn-ghost",
            onClick: async () => {
              const result = await services.store.startDemoSession("buyer");
              if (result.ok) {
                session = result.user;
                refreshSessionUI(session);
                toast("Demo buyer session started. Data stays in this browser.");
                resolve(true);
              } else {
                resolve(false);
              }
            },
          }]
          : []),
      ],
    });
  });
}

async function submitBrief() {
  if (!validateStep(4)) return;
  const submission = {
    brief: collectBrief(),
    contact: collectContact(),
    ...collectConsent(),
  };
  const validation = validateBuyerSubmission(submission);
  if (!validation.ok) {
    showErrors(validation.errors, form);
    const first = validation.errors[0];
    const step = Object.entries(STEP_FIELDS).find(([, fields]) => fields.includes(first.field))?.[0];
    if (step) showStep(Number(step));
    toast(first.message);
    return;
  }
  if (!(await ensureSession())) return;

  setButtonLoading(submitButton, true, "Finding matches…");
  alertRegion.hidden = true;
  try {
    const result = await services.store.createBuyerRequest(submission);
    if (!result.ok) {
      const authError = result.errors?.some((error) => error.code === "AUTH_REQUIRED");
      if (authError) {
        session = null;
        await ensureSession();
        return;
      }
      alertRegion.hidden = false;
      alertRegion.replaceChildren(alertBox({
        variant: "danger",
        title: "The brief was not submitted",
        message: result.errors?.map((error) => error.message).join(" ") || "Please review the form and try again.",
      }));
      if (result.errors?.some((error) => error.code === "MATCHING_DISABLED") && typeof services.store.previewMatches === "function") {
        const previewButton = createEl("button", { class: "btn btn-secondary", type: "button", text: "Preview matches locally" });
        previewButton.addEventListener("click", async () => {
          const preview = await services.store.previewMatches(submission);
          if (preview.ok) renderMatches(preview.matches, preview.meta);
          else toast("The preview could not be generated.");
        });
        alertRegion.append(previewButton);
      }
      alertRegion.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    try { window.sessionStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
    renderMatches(result.matches, result.meta);
    toast("Brief submitted. Your contact details remain private.");
  } catch (error) {
    console.error(error);
    alertRegion.hidden = false;
    alertRegion.replaceChildren(alertBox({
      variant: "danger",
      title: "Something went wrong",
      message: error.code === "AUTH_REQUIRED" ? "Sign in to submit your brief." : "The brief could not be submitted. Please try again.",
    }));
  } finally {
    setButtonLoading(submitButton, false);
  }
}

populateSelects();
restoreDraft();
renderCapabilities();
summaryCount.textContent = `${form.projectSummary.value.length.toLocaleString("en")} / 2,000`;

document.getElementById("category").addEventListener("change", () => {
  renderCapabilities();
  saveDraft();
});
form.projectSummary.addEventListener("input", () => {
  summaryCount.textContent = `${form.projectSummary.value.length.toLocaleString("en")} / 2,000`;
  saveDraft();
});
form.addEventListener("input", (event) => {
  if (event.target.name && !["contactName", "contactEmail", "contactPhone", "contactRole", "companyName", "companyWebsite"].includes(event.target.name)) {
    saveDraft();
  }
  if (event.target.matches("input, select, textarea")) fieldError(event.target, "");
});

document.querySelectorAll("[data-next]").forEach((button) => {
  button.addEventListener("click", () => {
    if (!validateStep(currentStep)) return;
    showStep(currentStep + 1);
  });
});
document.querySelectorAll("[data-back]").forEach((button) => {
  button.addEventListener("click", () => showStep(currentStep - 1));
});
document.querySelectorAll("[data-step-target]").forEach((button) => {
  button.addEventListener("click", () => {
    const target = Number(button.dataset.stepTarget);
    if (target === 5) {
      if (!resultSection.hidden) showStep(5);
      return;
    }
    if (target <= currentStep) showStep(target);
    else if (validateStep(currentStep)) showStep(target);
  });
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  submitBrief();
});
