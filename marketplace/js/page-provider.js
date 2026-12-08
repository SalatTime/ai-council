import { boot, toast, setButtonLoading } from "./page-utils.js";
import {
  ABUSE_REASONS,
  AVAILABILITY_OPTIONS,
  BUDGET_BANDS,
  CATEGORIES,
  COVERAGE_MODES,
  LANGUAGES,
  REGIONS,
  TEAM_SIZES,
  TIMELINES,
  getBudgetBand,
  getCapabilityLabel,
} from "./schemas.js";
import { createEl, formatDate, openModal, setMeta } from "./layout.js";

const { services, session: initialSession } = await boot({ active: "providers.html" });
let session = initialSession;
const loading = document.getElementById("provider-loading");
const detail = document.getElementById("provider-detail");
const notFound = document.getElementById("provider-not-found");
const slug = new URLSearchParams(window.location.search).get("slug") || "";

function label(list, id) {
  return list.find((item) => item.id === id)?.label || id;
}

function chips(items, className = "chip") {
  return createEl("div", { class: "chip-row" }, items.map((text) => createEl("span", { class: className, text })));
}

function section(title, content) {
  return createEl("section", { class: "panel", style: "display:grid; gap:10px" }, [
    createEl("h2", { style: "font-size:1.1rem", text: title }),
    content,
  ]);
}

function definitionList(rows) {
  const dl = createEl("dl", { style: "display:grid; gap:9px; margin:0" });
  for (const [term, value] of rows) {
    dl.append(createEl("div", { style: "display:grid; grid-template-columns:130px 1fr; gap:10px" }, [
      createEl("dt", { class: "tiny muted", text: term }),
      createEl("dd", { style: "margin:0; font-size:13.5px", text: value || "—" }),
    ]));
  }
  return dl;
}

function render(provider) {
  loading.hidden = true;
  detail.hidden = false;
  detail.replaceChildren(
    createEl("nav", { class: "small muted", "aria-label": "Breadcrumb", style: "margin-bottom:18px" }, [
      createEl("a", { href: "index.html", text: "Home" }),
      " / ",
      createEl("a", { href: "providers.html", text: "Providers" }),
      " / ",
      createEl("span", { text: provider.name }),
    ]),
    createEl("div", { class: "row-between", style: "align-items:flex-start" }, [
      createEl("div", { class: "stack-sm", style: "max-width:760px" }, [
        createEl("div", { class: "row" }, [
          createEl("h1", { style: "font-size:clamp(2rem,4vw,3rem)", text: provider.name }),
          createEl("span", { class: "badge badge-teal", text: "Verified" }),
        ]),
        createEl("p", { class: "lead", text: provider.tagline || "" }),
        chips((provider.categories || []).map((id) => label(CATEGORIES, id)), "chip chip-teal"),
      ]),
      createEl("div", { class: "stack-sm", style: "min-width:220px" }, [
        createEl("a", { class: "btn btn-primary", href: "buyer-request.html", text: "Submit a brief" }),
        createEl("button", { class: "btn btn-ghost btn-sm", type: "button", id: "report-provider", text: "Report this profile" }),
      ]),
    ]),
    createEl("div", { class: "grid-2", style: "margin-top:28px" }, [
      section("About", createEl("p", { class: "small muted", style: "white-space:pre-line", text: provider.description || "" })),
      section("Capabilities", chips((provider.capabilities || []).map(getCapabilityLabel))),
      section("Commercial fit", definitionList([
        ["Budget bands", (provider.budgetBands || []).map((id) => getBudgetBand(id)?.label || id).join(", ")],
        ["Delivery windows", (provider.timelines || []).map((id) => label(TIMELINES, id)).join(", ")],
        ["Availability", label(AVAILABILITY_OPTIONS, provider.availability)],
      ])),
      section("Coverage", definitionList([
        ["Modes", (provider.coverage || []).map((id) => label(COVERAGE_MODES, id)).join(", ")],
        ["Regions", (provider.regions || []).map((id) => label(REGIONS, id)).join(", ")],
        ["Languages", (provider.languages || []).map((id) => label(LANGUAGES, id)).join(", ")],
      ])),
      section("Verification", definitionList([
        ["Status", "Verified by MatchBrief"],
        ["Verified", formatDate(provider.verifiedAt)],
        ["Team size", label(TEAM_SIZES, provider.teamSize)],
        ["Founded", provider.foundedYear ? String(provider.foundedYear) : "—"],
        ["Website", provider.website || "—"],
      ])),
      section("Contact privacy", createEl("div", { class: "stack-sm" }, [
        createEl("p", { class: "small muted", text: "MatchBrief does not publish provider contact details. If a buyer submits a brief that matches this profile, the provider can express interest. The buyer then decides whether to approve an intro and share contact details." }),
        createEl("p", { class: "tiny muted", text: "Matched providers are independent businesses. MatchBrief is not a party to any contract and does not guarantee outcomes." }),
      ])),
    ]),
  );

  const reportButton = document.getElementById("report-provider");
  reportButton?.addEventListener("click", () => openReportModal(provider));

  setMeta({
    title: `${provider.name} — Verified provider — MatchBrief`,
    description: `${provider.tagline || "Verified independent provider"} Explore capabilities, coverage, languages and availability. Contact details stay private until a buyer approves an intro.`,
    canonical: `https://matchbrief-pilot.onrender.com/provider.html?slug=${encodeURIComponent(provider.slug)}`,
    type: "profile",
  });

  const jsonld = document.getElementById("provider-jsonld");
  if (jsonld) {
    jsonld.textContent = JSON.stringify({
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "BreadcrumbList",
          "itemListElement": [
            { "@type": "ListItem", "position": 1, "name": "Home", "item": "https://matchbrief-pilot.onrender.com/" },
            { "@type": "ListItem", "position": 2, "name": "Provider directory", "item": "https://matchbrief-pilot.onrender.com/providers.html" },
            { "@type": "ListItem", "position": 3, "name": provider.name, "item": `https://matchbrief-pilot.onrender.com/provider.html?slug=${encodeURIComponent(provider.slug)}` },
          ],
        },
        {
          "@type": "Organization",
          "name": provider.name,
          "description": provider.description,
          "url": provider.website,
          "areaServed": (provider.regions || []).map((id) => label(REGIONS, id)),
        },
      ],
    });
  }
}

async function ensureSession() {
  if (session) return true;
  return new Promise((resolve) => {
    openModal({
      title: "Sign in to report a profile",
      description: "Reports are attached to an account so moderators can follow up. You can also use the local demo sandbox.",
      actions: [
        { label: "Sign in", className: "btn btn-secondary", onClick: () => { window.location.href = "sign-in.html?next=providers.html"; } },
        {
          label: "Use demo account",
          className: "btn btn-primary",
          onClick: async () => {
            const result = await services.store.startDemoSession("buyer");
            if (result.ok) {
              session = result.user;
              toast("Demo session started.");
              resolve(true);
            } else resolve(false);
          },
        },
      ],
    });
  });
}

function openReportModal(provider) {
  const form = createEl("form", { class: "stack", novalidate: "" }, [
    createEl("div", { class: "field" }, [
      createEl("label", { for: "report-reason", text: "Reason" }),
      createEl("select", { id: "report-reason", name: "reason", required: "" }, ABUSE_REASONS.map((reason) => createEl("option", { value: reason.id, text: reason.label }))),
    ]),
    createEl("div", { class: "field" }, [
      createEl("label", { for: "report-details", text: "What happened?" }),
      createEl("textarea", { id: "report-details", name: "details", minlength: "20", maxlength: "2000", required: "", placeholder: "Describe the issue. Do not include passwords, API keys or sensitive files." }),
    ]),
    createEl("div", { class: "field" }, [
      createEl("label", { for: "report-email", text: "Your email (optional)" }),
      createEl("input", { id: "report-email", name: "reporterEmail", type: "email", maxlength: "254", autocomplete: "email" }),
    ]),
    createEl("div", { class: "honeypot", "aria-hidden": "true" }, [
      createEl("label", { for: "report-website", text: "Leave blank" }),
      createEl("input", { id: "report-website", name: "honeypot", type: "text", tabindex: "-1", autocomplete: "off" }),
    ]),
    createEl("p", { class: "tiny muted", text: "Reports are reviewed by a human moderator. False or abusive reports may be rejected." }),
    createEl("div", { class: "modal-actions" }, [
      createEl("button", { class: "btn btn-primary", type: "submit", text: "Send report" }),
    ]),
  ]);
  const modal = openModal({
    title: `Report ${provider.name}`,
    description: "Tell us what is wrong with this profile. We will review it and may suspend the profile.",
    content: form,
    actions: [{ label: "Cancel", className: "btn btn-ghost" }],
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!(await ensureSession())) return;
    const button = form.querySelector('button[type="submit"]');
    setButtonLoading(button, true, "Sending…");
    const result = await services.store.createAbuseReport({
      targetType: "provider",
      targetId: provider.id,
      reason: form.reason.value,
      details: form.details.value,
      reporterEmail: form.reporterEmail.value,
      honeypot: form.honeypot.value,
    });
    setButtonLoading(button, false);
    if (!result.ok) {
      toast(result.errors?.[0]?.message || "The report could not be sent.");
      return;
    }
    modal.close();
    toast("Report received. A moderator will review it.");
  });
}

if (!slug) {
  loading.hidden = true;
  notFound.hidden = false;
} else {
  try {
    const provider = await services.store.getProviderBySlug(slug);
    if (!provider) {
      loading.hidden = true;
      notFound.hidden = false;
    } else {
      render(provider);
    }
  } catch (error) {
    console.error(error);
    loading.hidden = true;
    notFound.hidden = false;
  }
}
