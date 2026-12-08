import { boot, toast } from "./page-utils.js";
import {
  AVAILABILITY_OPTIONS,
  BUDGET_BANDS,
  CATEGORIES,
  COVERAGE_MODES,
  LANGUAGES,
  TIMELINES,
  getBudgetBand,
} from "./schemas.js";
import { confirmDialog, createEl, downloadFile, formatDate, openModal } from "./layout.js";

const { services, session, authorized } = await boot({
  active: "buyer-dashboard.html",
  requireAuth: true,
  roles: ["buyer", "both"],
});
if (!authorized) {
  // boot() has redirected or will show the access decision.
} else {
  init();
}

function idOf(record) {
  return record?.id || record?.$id || "";
}

function label(list, id) {
  return list.find((item) => item.id === id)?.label || id || "—";
}

function maskEmail(email) {
  if (!email) return "—";
  const [name, domain] = String(email).split("@");
  if (!domain) return "—";
  return `${name.slice(0, 2)}${"•".repeat(Math.max(2, name.length - 2))}@${domain}`;
}

function maskPhone(phone) {
  if (!phone) return "Not provided";
  return `${"•".repeat(Math.max(0, phone.length - 4))}${phone.slice(-4)}`;
}

function statusBadge(status) {
  const map = {
    requested: ["badge-amber", "Awaiting your decision"],
    approved: ["badge-success", "Approved"],
    declined: ["badge-danger", "Declined"],
    suggested: ["badge-blue", "Suggested"],
    matched: ["badge-teal", "Matched"],
    withdrawn: ["badge", "Withdrawn"],
    expired: ["badge-amber", "Expired"],
  };
  const [className, text] = map[status] || ["badge", status || "Unknown"];
  return createEl("span", { class: `badge ${className}`, text });
}

function matchRow(match) {
  const provider = match.provider || {};
  const name = provider.name || match.providerName || "Matched provider";
  const slug = provider.slug || match.providerSlug || "";
  const reasons = match.reasons || [];
  return createEl("div", { class: "list-item" }, [
    createEl("div", { style: "min-width:0" }, [
      createEl("div", { class: "row" }, [
        createEl("h4", { text: name }),
        createEl("span", { class: "badge badge-plain", text: `${match.score ?? "—"} / 100` }),
      ]),
      createEl("p", { text: reasons[0] || "Match reason available in the brief result." }),
    ]),
    createEl("div", { class: "actions" }, [
      slug ? createEl("a", { class: "btn btn-secondary btn-sm", href: `provider.html?slug=${encodeURIComponent(slug)}`, text: "View profile" }) : null,
    ]),
  ]);
}

function contactPanel(contact) {
  const panel = createEl("div", { class: "panel panel-soft", style: "margin-top:12px" });
  const email = createEl("span", { text: maskEmail(contact?.contactEmail) });
  const phone = createEl("span", { text: maskPhone(contact?.contactPhone) });
  const toggle = createEl("button", { class: "btn btn-ghost btn-sm", type: "button", text: "Reveal my contact details" });
  toggle.addEventListener("click", () => {
    const revealed = toggle.dataset.revealed === "true";
    email.textContent = revealed ? maskEmail(contact?.contactEmail) : contact?.contactEmail || "—";
    phone.textContent = revealed ? maskPhone(contact?.contactPhone) : contact?.contactPhone || "Not provided";
    toggle.dataset.revealed = String(!revealed);
    toggle.textContent = revealed ? "Reveal my contact details" : "Hide my contact details";
  });
  panel.append(
    createEl("div", { class: "row-between" }, [
      createEl("div", {}, [
        createEl("strong", { class: "small", text: "Your private contact record" }),
        createEl("div", { class: "tiny muted" }, [createEl("span", { text: "Email: " }), email, createEl("span", { text: " · Phone: " }), phone]),
      ]),
      toggle,
    ]),
  );
  return panel;
}

function requestCard(request) {
  const id = idOf(request);
  const matches = request.matches || [];
  const card = createEl("article", { class: "card", style: "display:grid; gap:14px" });
  card.append(
    createEl("div", { class: "row-between" }, [
      createEl("div", { style: "min-width:0" }, [
        createEl("div", { class: "row" }, [
          createEl("h3", { text: request.projectTitle || "Untitled brief" }),
          statusBadge(request.status),
        ]),
        createEl("p", { class: "tiny muted", text: `Submitted ${formatDate(request.createdAt)}` }),
      ]),
      createEl("span", { class: "badge badge-plain", text: `${matches.length} match${matches.length === 1 ? "" : "es"}` }),
    ]),
    createEl("p", { class: "small muted", style: "white-space:pre-line", text: request.projectSummary || "" }),
    createEl("div", { class: "chip-row" }, [
      createEl("span", { class: "chip chip-teal", text: label(CATEGORIES, request.category) }),
      createEl("span", { class: "chip", text: getBudgetBand(request.budgetBand)?.shortLabel || label(BUDGET_BANDS, request.budgetBand) }),
      createEl("span", { class: "chip", text: label(TIMELINES, request.timeline) }),
      createEl("span", { class: "chip", text: label(COVERAGE_MODES, request.coverage) }),
      createEl("span", { class: "chip", text: label(LANGUAGES, request.language) }),
      createEl("span", { class: "chip", text: label(AVAILABILITY_OPTIONS, request.availability) }),
    ]),
    createEl("div", { class: "stack-sm" }, [
      createEl("h4", { text: "Provider matches" }),
      matches.length
        ? createEl("div", { class: "list" }, matches.map(matchRow))
        : createEl("p", { class: "small muted", text: "No matches met the current threshold. You can submit a revised brief with a wider budget, timeline or coverage." }),
    ]),
  );
  if (request.contact) card.append(contactPanel(request.contact));
  return card;
}

function introCard(intro, requests) {
  const request = requests.find((item) => idOf(item) === (intro.requestId || intro.requestId));
  const provider = intro.provider || {};
  const name = provider.name || intro.providerName || "Provider";
  const card = createEl("article", { class: "card", style: "display:grid; gap:12px" });
  card.append(
    createEl("div", { class: "row-between" }, [
      createEl("div", {}, [
        createEl("h3", { text: name }),
        createEl("p", { class: "tiny muted", text: `For: ${request?.projectTitle || "your brief"} · ${formatDate(intro.createdAt)}` }),
      ]),
      statusBadge(intro.status),
    ]),
    createEl("p", { class: "small muted", text: intro.status === "requested" ? "This provider expressed interest in the anonymised brief. Approve only if you want MatchBrief to share your contact details with this provider." : "This intro is no longer waiting for your decision." }),
  );
  if (intro.status === "requested") {
    const approve = createEl("button", { class: "btn btn-primary btn-sm", type: "button", text: "Approve contact sharing" });
    const decline = createEl("button", { class: "btn btn-ghost btn-sm", type: "button", text: "Decline" });
    approve.addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: "Share your contact details?",
        message: `MatchBrief will share your name, email, phone and company with ${name} for this brief. Only approve if you want this provider to contact you.`,
        confirmLabel: "Approve and share",
      });
      if (!ok) return;
      const result = await services.store.approveIntro(idOf(intro));
      if (!result.ok) {
        toast(result.errors?.[0]?.message || "The intro could not be approved.");
        return;
      }
      toast("Contact sharing approved for this provider.");
      refresh();
    });
    decline.addEventListener("click", async () => {
      const result = await services.store.declineIntro(idOf(intro));
      if (!result.ok) {
        toast(result.errors?.[0]?.message || "The intro could not be declined.");
        return;
      }
      toast("Intro declined. Your contact details were not shared.");
      refresh();
    });
    card.append(createEl("div", { class: "row" }, [approve, decline]));
  }
  if (intro.status === "approved") {
    card.append(createEl("div", { class: "alert alert-success" }, [
      createEl("div", {}, [
        createEl("strong", { text: "Contact shared" }),
        createEl("span", { text: "You approved this intro. The provider can now contact you about this brief. You can still report misuse." }),
      ]),
    ]));
  }
  return card;
}

function csvEscape(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

async function refresh() {
  const requests = await services.store.listBuyerRequests();
  const intros = await services.store.listBuyerIntros();
  const requestList = document.getElementById("requests-list");
  const introList = document.getElementById("intros-list");
  requestList.replaceChildren(...requests.map(requestCard));
  document.getElementById("requests-empty").hidden = requests.length !== 0;
  introList.replaceChildren(...intros.map((intro) => introCard(intro, requests)));
  document.getElementById("intros-empty").hidden = intros.length !== 0;
  document.getElementById("stat-requests").textContent = String(requests.length);
  document.getElementById("stat-matches").textContent = String(requests.reduce((sum, request) => sum + (request.matches?.length || 0), 0));
  document.getElementById("stat-pending").textContent = String(intros.filter((intro) => intro.status === "requested").length);
  document.getElementById("stat-approved").textContent = String(intros.filter((intro) => intro.status === "approved").length);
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

function setupDataActions() {
  document.getElementById("export-json").addEventListener("click", async () => {
    const data = await services.store.exportMyData();
    downloadFile("matchbrief-export.json", JSON.stringify(data, null, 2), "application/json;charset=utf-8");
    toast("JSON export downloaded.");
  });
  document.getElementById("export-csv").addEventListener("click", async () => {
    const requests = await services.store.listBuyerRequests();
    const header = ["id", "projectTitle", "category", "budgetBand", "timeline", "coverage", "region", "language", "availability", "status", "createdAt", "matches"];
    const rows = requests.map((request) => [
      idOf(request),
      request.projectTitle,
      request.category,
      request.budgetBand,
      request.timeline,
      request.coverage,
      request.region,
      request.language,
      request.availability,
      request.status,
      request.createdAt,
      (request.matches || []).length,
    ]);
    const csv = [header, ...rows].map((row) => row.map(csvEscape).join(",")).join("\n");
    downloadFile("matchbrief-briefs.csv", csv, "text/csv;charset=utf-8");
    toast("CSV export downloaded.");
  });
  document.getElementById("print-data").addEventListener("click", () => window.print());
  document.getElementById("delete-data").addEventListener("click", async () => {
    const ok = await confirmDialog({
      title: "Delete marketplace data?",
      message: "This removes your MatchBrief profile, briefs, private contacts, matches, intro history and linked support messages, then signs you out. Your Neon Auth login identity and email remain; request their separate removal through the Privacy contact form.",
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
    toast("The dashboard could not be loaded.");
  });
}
