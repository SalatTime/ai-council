import { boot, toast } from "./page-utils.js";
import {
  AVAILABILITY_OPTIONS,
  BUDGET_BANDS,
  CATEGORIES,
  COVERAGE_MODES,
  LANGUAGES,
  PLANS,
  REGIONS,
  TIMELINES,
  getBudgetBand,
} from "./schemas.js";
import { confirmDialog, createEl, downloadFile, formatDate, openModal } from "./layout.js";

const { services, authorized } = await boot({
  active: "provider-dashboard.html",
  requireAuth: true,
  roles: ["provider", "both"],
});
if (authorized) init();

function idOf(record) {
  return record?.id || record?.$id || "";
}

function label(list, id) {
  return list.find((item) => item.id === id)?.label || id || "—";
}

function statusBadge(status) {
  const map = {
    new: ["badge-blue", "New"],
    intro_requested: ["badge-amber", "Interest sent"],
    approved: ["badge-success", "Contact shared"],
    declined: ["badge-danger", "Declined"],
    expired: ["badge-amber", "Expired"],
  };
  const [className, text] = map[status] || ["badge", status || "Unknown"];
  return createEl("span", { class: `badge ${className}`, text });
}

function opportunityCard(opportunity) {
  const brief = opportunity.brief || {};
  const id = idOf(opportunity);
  const card = createEl("article", { class: "card", style: "display:grid; gap:14px" });
  const structuredTitle = `${label(CATEGORIES, brief.category)} · ${getBudgetBand(brief.budgetBand)?.shortLabel || label(BUDGET_BANDS, brief.budgetBand)} · ${label(TIMELINES, brief.timeline)}`;
  const parts = [
    createEl("div", { class: "row-between" }, [
      createEl("div", { style: "min-width:0" }, [
        createEl("div", { class: "row" }, [
          createEl("h3", { text: structuredTitle }),
          statusBadge(opportunity.status),
        ]),
        createEl("p", { class: "tiny muted", text: `Matched ${formatDate(opportunity.createdAt)} · relevance ${opportunity.score ?? "—"} / 100` }),
      ]),
      createEl("span", { class: "badge badge-plain", text: "Buyer identity hidden" }),
    ]),
    createEl("p", { class: "small muted", text: "This is a structured, anonymised brief. The buyer-written title and summary stay private until the buyer approves a specific intro." }),
    createEl("div", { class: "chip-row" }, [
      createEl("span", { class: "chip chip-teal", text: label(CATEGORIES, brief.category) }),
      createEl("span", { class: "chip", text: getBudgetBand(brief.budgetBand)?.shortLabel || label(BUDGET_BANDS, brief.budgetBand) }),
      createEl("span", { class: "chip", text: label(TIMELINES, brief.timeline) }),
      createEl("span", { class: "chip", text: label(COVERAGE_MODES, brief.coverage) }),
      createEl("span", { class: "chip", text: label(REGIONS, brief.region) }),
      createEl("span", { class: "chip", text: label(LANGUAGES, brief.language) }),
      createEl("span", { class: "chip", text: label(AVAILABILITY_OPTIONS, brief.availability) }),
    ]),
    createEl("ul", { class: "reason-list" }, (opportunity.reasons || []).map((reason) => createEl("li", { text: reason }))),
    (opportunity.uncertainties || []).length
      ? createEl("ul", { class: "reason-list uncertainty-list" }, opportunity.uncertainties.map((item) => createEl("li", { text: item })))
      : null,
  ];
  card.append(...parts.filter(Boolean));

  if (opportunity.contactUnlocked && opportunity.contact) {
    const contact = opportunity.contact;
    card.append(
      createEl("div", { class: "alert alert-success" }, [
        createEl("div", {}, [
          createEl("strong", { text: "Buyer approved this intro" }),
          createEl("span", { text: "Contact details were shared with your account after explicit buyer approval." }),
          createEl("div", { class: "small", style: "margin-top:8px" }, [
            createEl("div", { text: `${contact.contactName} · ${contact.companyName}` }),
            createEl("div", { text: `Email: ${contact.contactEmail}` }),
            contact.contactPhone ? createEl("div", { text: `Phone: ${contact.contactPhone}` }) : null,
            createEl("div", { class: "tiny muted", text: `Approved ${formatDate(contact.approvedAt, { withTime: true })} · consent ${contact.consentVersion || "recorded"}` }),
          ]),
        ]),
      ]),
    );
  } else {
    card.append(
      createEl("div", { class: "panel panel-soft" }, [
        createEl("div", { class: "row-between" }, [
          createEl("div", {}, [
            createEl("strong", { class: "small", text: "Buyer contact is locked" }),
            createEl("p", { class: "tiny muted", style: "margin-top:4px", text: "You can express interest in the anonymised brief. The buyer must approve before any contact details are shared." }),
          ]),
          createEl("span", { class: "badge", text: "Locked" }),
        ]),
      ]),
    );
  }

  if (opportunity.status === "new") {
    const button = createEl("button", { class: "btn btn-primary btn-sm", type: "button", text: "Express interest" });
    button.addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: "Express interest in this brief?",
        message: "This uses one intro request from your plan allowance. The buyer decides whether to approve contact sharing. Do not promise outcomes or pressure the buyer.",
        confirmLabel: "Express interest",
      });
      if (!ok) return;
      try {
        const result = await services.store.expressInterest(id);
        if (!result.ok) {
          toast(result.errors?.[0]?.message || "Interest could not be sent.");
          return;
        }
        toast("Interest sent. The buyer will decide whether to share contact details.");
        refresh();
      } catch (error) {
        toast(error?.message || "Interest could not be sent. The protected function may be disabled.");
      }
    });
    card.append(createEl("div", { class: "row" }, [button, createEl("span", { class: "tiny muted", text: "No contact details are revealed by expressing interest." })]));
  }

  return card;
}

function planCard(plan) {
  return createEl("article", { class: `price-card${plan.id === "growth" ? " featured" : ""}` }, [
    createEl("span", { class: "badge badge-plain", text: plan.name }),
    createEl("div", { class: "price" }, [createEl("strong", { text: plan.priceLabel }), createEl("span", { text: plan.cadence })]),
    createEl("ul", {}, plan.features.map((feature) => createEl("li", { text: feature }))),
    (() => {
      const button = createEl("button", { class: "btn btn-secondary", type: "button", text: plan.id === "free" ? "Current free tier" : "Request pilot access" });
      button.disabled = plan.id === "free";
      button.addEventListener("click", async () => {
        const result = await services.payments.requestUpgrade(plan.id);
        openModal({
          title: result.ok ? "Upgrade requested" : "Billing is disabled",
          description: result.message,
          actions: [{ label: "Close", className: "btn btn-primary" }],
        });
      });
      return button;
    })(),
  ]);
}

function renderMembership(membership) {
  const summary = document.getElementById("membership-summary");
  const plan = membership.plan || PLANS[0];
  summary.replaceChildren(
    createEl("div", { class: "card" }, [
      createEl("span", { class: "badge badge-teal", text: `${plan.name} plan` }),
      createEl("h2", { style: "font-size:1.3rem; margin-top:12px", text: "Your pilot allowance" }),
      createEl("div", { class: "stack-sm", style: "margin-top:12px" }, [
        createEl("div", { class: "row-between" }, [createEl("span", { class: "small muted", text: "Opportunities" }), createEl("strong", { text: `${membership.opportunitiesUsed || 0} / ${membership.opportunitiesLimit || plan.includedOpportunities}` })]),
        createEl("div", { class: "row-between" }, [createEl("span", { class: "small muted", text: "Intro requests" }), createEl("strong", { text: `${membership.introRequestsUsed || 0} / ${membership.introRequestsLimit || plan.includedIntroRequests}` })]),
        createEl("div", { class: "row-between" }, [createEl("span", { class: "small muted", text: "Credits" }), createEl("strong", { text: String(membership.credits || 0) })]),
      ]),
    ]),
    createEl("div", { class: "card" }, [
      createEl("span", { class: "badge badge-amber", text: "Payments disabled" }),
      createEl("h2", { style: "font-size:1.3rem; margin-top:12px", text: "Manual pilot workflow" }),
      createEl("p", { class: "small muted", style: "margin-top:8px", text: "No checkout, card charge or automatic renewal is available. If a plan is approved for the pilot, activation is handled manually after legal, tax and payout review. Nothing in this page creates a billing obligation." }),
      createEl("p", { class: "tiny muted", style: "margin-top:10px", text: "Plan prices and allowances are product hypotheses, not a live offer." }),
    ]),
  );
  document.getElementById("plan-grid").replaceChildren(...PLANS.map(planCard));
}

async function refresh() {
  const [opportunities, membership, profile] = await Promise.all([
    services.store.listProviderOpportunities(),
    services.store.getMembership(),
    services.store.getMyProviderProfile().catch(() => null),
  ]);
  const list = document.getElementById("opportunities-list");
  list.replaceChildren(...opportunities.map(opportunityCard));
  document.getElementById("opportunities-empty").hidden = opportunities.length !== 0;
  document.getElementById("stat-opportunities").textContent = String(opportunities.length);
  document.getElementById("stat-new").textContent = String(opportunities.filter((item) => item.status === "new").length);
  document.getElementById("stat-intros").textContent = String(opportunities.filter((item) => item.status === "intro_requested").length);
  document.getElementById("stat-contacts").textContent = String(opportunities.filter((item) => item.contactUnlocked).length);
  renderMembership(membership);

  const banner = document.getElementById("verification-banner");
  if (!profile) {
    banner.hidden = false;
    banner.replaceChildren(createEl("div", {}, [
      createEl("strong", { text: "No provider profile yet" }),
      createEl("span", { text: " Create a profile to appear in the directory and receive matched opportunities." }),
      createEl("div", { class: "row", style: "margin-top:8px" }, [createEl("a", { class: "btn btn-secondary btn-sm", href: "provider-onboarding.html", text: "Create profile" })]),
    ]));
  } else if (profile.verificationStatus !== "verified") {
    banner.hidden = false;
    banner.replaceChildren(createEl("div", {}, [
      createEl("strong", { text: "Profile pending verification" }),
      createEl("span", { text: " Your profile is saved privately but is not in the public directory yet. A reviewer must verify it before publication." }),
    ]));
  } else {
    banner.hidden = true;
  }
}

function setupTabs() {
  const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      tabs.forEach((item) => item.setAttribute("aria-selected", String(item === tab)));
      document.querySelectorAll('[role="tabpanel"]').forEach((panel) => {
        panel.hidden = panel.id !== tab.getAttribute("aria-controls");
      });
    });
  });
}

function csvEscape(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function setupDataActions() {
  document.getElementById("export-json").addEventListener("click", async () => {
    const data = await services.store.exportMyData();
    downloadFile("matchbrief-provider-export.json", JSON.stringify(data, null, 2), "application/json;charset=utf-8");
    toast("JSON export downloaded.");
  });
  document.getElementById("export-csv").addEventListener("click", async () => {
    const opportunities = await services.store.listProviderOpportunities();
    const header = ["id", "description", "category", "budgetBand", "timeline", "coverage", "region", "language", "availability", "score", "status", "createdAt", "contactUnlocked"];
    const rows = opportunities.map((opportunity) => {
      const brief = opportunity.brief || {};
      const description = `${label(CATEGORIES, brief.category)} · ${getBudgetBand(brief.budgetBand)?.shortLabel || label(BUDGET_BANDS, brief.budgetBand)} · ${label(TIMELINES, brief.timeline)}`;
      return [idOf(opportunity), description, brief.category, brief.budgetBand, brief.timeline, brief.coverage, brief.region, brief.language, brief.availability, opportunity.score, opportunity.status, opportunity.createdAt, opportunity.contactUnlocked];
    });
    const csv = [header, ...rows].map((row) => row.map(csvEscape).join(",")).join("\n");
    downloadFile("matchbrief-opportunities.csv", csv, "text/csv;charset=utf-8");
    toast("CSV export downloaded.");
  });
  document.getElementById("print-data").addEventListener("click", () => window.print());
  document.getElementById("delete-data").addEventListener("click", async () => {
    const ok = await confirmDialog({
      title: "Delete marketplace data?",
      message: "This removes your MatchBrief profile, provider opportunities, intros and linked support messages, then signs you out. Your Neon Auth login identity and email remain; request their separate removal through the Privacy contact form.",
      confirmLabel: "Delete marketplace data",
      danger: true,
    });
    if (!ok) return;
    const result = typeof services.store.deleteMyDemoData === "function"
      ? await services.store.deleteMyDemoData()
      : await services.store.deleteMyData();
    if (!result.ok) {
      toast("Your data could not be deleted. Use the contact form if this continues.");
      return;
    }
    toast("Your MatchBrief marketplace data has been deleted.");
    try { await services.store.signOut(); } catch { /* Data deletion must not be undone by a sign-out failure. */ }
    window.location.assign("index.html");
  });
}

function init() {
  setupTabs();
  setupDataActions();
  refresh().catch((error) => {
    console.error(error);
    toast(`The provider dashboard could not be loaded. ${error?.message || ""}`);
  });
}
