import { boot, toast } from "./page-utils.js";
import { CATEGORIES, getBudgetBand } from "./schemas.js";
import { alertBox, createEl, formatDate } from "./layout.js";

const { services, session, authorized } = await boot({ requireAuth: true });
if (authorized) {
  const isAdmin = Boolean(session?.labels?.includes("admin"));
  const gate = document.getElementById("admin-gate");
  const content = document.getElementById("admin-content");
  const alertRegion = document.getElementById("admin-alert");
  const enableButton = document.getElementById("enable-demo-admin");

  if (!isAdmin) {
    gate.hidden = false;
    content.hidden = true;
    if (services.mode !== "demo") {
      enableButton.hidden = true;
      alertRegion.hidden = false;
      alertRegion.replaceChildren(alertBox({
        variant: "warning",
        title: "Connected moderation is disabled",
        message: "The protected moderation function is not available. Admin actions fail closed unless the account has the database-owned admin flag.",
      }));
    }
  } else {
    gate.hidden = true;
    content.hidden = false;
    init();
  }

  enableButton?.addEventListener("click", async () => {
    try {
      const result = await services.store.enableDemoAdmin();
      if (result.ok) window.location.reload();
      else toast("The demo admin preview could not be enabled.");
    } catch (error) {
      toast(error?.message || "The demo admin preview could not be enabled.");
    }
  });

  function idOf(record) {
    return record?.id || record?.$id || "";
  }

  function label(list, id) {
    return list.find((item) => item.id === id)?.label || id || "—";
  }

  function providerCard(provider) {
    const actions = createEl("div", { class: "actions" });
    if (provider.verificationStatus !== "verified") {
      const verify = createEl("button", { class: "btn btn-primary btn-sm", type: "button", text: "Verify and publish" });
      verify.addEventListener("click", async () => {
        const result = await services.store.adminSetProviderStatus(idOf(provider), "verified");
        if (!result.ok) return toast(result.errors?.[0]?.message || "The profile could not be verified.");
        toast("Provider verified and published.");
        refresh();
      });
      actions.append(verify);
    }
    const suspend = createEl("button", { class: "btn btn-ghost btn-sm", type: "button", text: "Suspend" });
    suspend.addEventListener("click", async () => {
      const result = await services.store.adminSetProviderStatus(idOf(provider), "suspended");
      if (!result.ok) return toast(result.errors?.[0]?.message || "The profile could not be suspended.");
      toast("Provider suspended.");
      refresh();
    });
    actions.append(suspend);
    return createEl("article", { class: "list-item" }, [
      createEl("div", { style: "min-width:0" }, [
        createEl("div", { class: "row" }, [
          createEl("h4", { text: provider.name || "Unnamed provider" }),
          createEl("span", { class: `badge ${provider.verificationStatus === "verified" ? "badge-success" : "badge-amber"}`, text: provider.verificationStatus || "pending" }),
        ]),
        createEl("p", { text: provider.tagline || "" }),
        createEl("div", { class: "chip-row" }, (provider.categories || []).map((id) => createEl("span", { class: "chip", text: label(CATEGORIES, id) }))),
        provider.website ? createEl("p", { class: "tiny muted", text: provider.website }) : null,
      ]),
      actions,
    ]);
  }

  function reportCard(report) {
    const actions = createEl("div", { class: "actions" });
    const resolve = createEl("button", { class: "btn btn-primary btn-sm", type: "button", text: "Resolve" });
    resolve.addEventListener("click", async () => {
      const result = await services.store.adminResolveAbuse(idOf(report), "resolved");
      if (!result.ok) return toast(result.errors?.[0]?.message || "The report could not be updated.");
      toast("Report resolved.");
      refresh();
    });
    const dismiss = createEl("button", { class: "btn btn-ghost btn-sm", type: "button", text: "Dismiss" });
    dismiss.addEventListener("click", async () => {
      const result = await services.store.adminResolveAbuse(idOf(report), "dismissed");
      if (!result.ok) return toast(result.errors?.[0]?.message || "The report could not be updated.");
      toast("Report dismissed.");
      refresh();
    });
    actions.append(resolve, dismiss);
    return createEl("article", { class: "list-item" }, [
      createEl("div", { style: "min-width:0" }, [
        createEl("div", { class: "row" }, [
          createEl("h4", { text: `${report.reason} · ${report.targetType}` }),
          createEl("span", { class: `badge ${report.status === "open" ? "badge-amber" : "badge"}`, text: report.status }),
        ]),
        createEl("p", { text: report.details }),
        createEl("p", { class: "tiny muted", text: `Target: ${report.targetId} · Reported ${formatDate(report.createdAt)}` }),
      ]),
      actions,
    ]);
  }

  function supportMessageCard(message) {
    const actions = createEl("div", { class: "actions" });
    if (message.status !== "resolved") {
      if (message.status === "new") {
        const reviewing = createEl("button", { class: "btn btn-ghost btn-sm", type: "button", text: "Mark reviewing" });
        reviewing.addEventListener("click", async () => {
          const result = await services.store.adminResolveContactMessage(idOf(message), "reviewing");
          if (!result.ok) return toast(result.errors?.[0]?.message || "The support message could not be updated.");
          toast("Message marked as reviewing.");
          refresh();
        });
        actions.append(reviewing);
      }
      const resolve = createEl("button", { class: "btn btn-primary btn-sm", type: "button", text: "Resolve" });
      resolve.addEventListener("click", async () => {
        const result = await services.store.adminResolveContactMessage(idOf(message), "resolved");
        if (!result.ok) return toast(result.errors?.[0]?.message || "The support message could not be resolved.");
        toast("Support message resolved.");
        refresh();
      });
      actions.append(resolve);
    }
    return createEl("article", { class: "list-item" }, [
      createEl("div", { style: "min-width:0" }, [
        createEl("div", { class: "row" }, [
          createEl("h4", { text: message.topic || "Support message" }),
          createEl("span", { class: `badge ${message.status === "new" ? "badge-amber" : "badge-plain"}`, text: message.status || "new" }),
        ]),
        createEl("p", { text: message.message || "" }),
        createEl("p", { class: "tiny muted", text: `${message.name || "Unknown"} · ${message.email || "No email"} · ${formatDate(message.createdAt, { withTime: true })}` }),
      ]),
      actions,
    ]);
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

  async function refresh() {
    const data = await services.store.getAdminData();
    const pending = [...(data.pendingProviders || []), ...(data.verifiedProviders || [])];
    document.getElementById("pending-providers").replaceChildren(...pending.map(providerCard));
    document.getElementById("pending-empty").hidden = pending.length !== 0;
    document.getElementById("abuse-reports").replaceChildren(...(data.abuseReports || []).map(reportCard));
    document.getElementById("reports-empty").hidden = (data.abuseReports || []).length !== 0;
    document.getElementById("request-rows").replaceChildren(...(data.requests || []).map((request) => createEl("tr", {}, [
      createEl("td", { text: request.projectTitle }),
      createEl("td", { text: label(CATEGORIES, request.category) }),
      createEl("td", { text: getBudgetBand(request.budgetBand)?.shortLabel || request.budgetBand }),
      createEl("td", { text: request.status }),
      createEl("td", { text: formatDate(request.createdAt) }),
    ])));
    document.getElementById("audit-rows").replaceChildren(...(data.auditLog || []).map((event) => createEl("tr", {}, [
      createEl("td", { text: formatDate(event.createdAt, { withTime: true }) }),
      createEl("td", { text: event.action }),
      createEl("td", { text: `${event.targetType || ""} ${event.targetId || ""}`.trim() }),
      createEl("td", { text: event.detail || "" }),
    ])));
    const supportMessages = data.contactMessages || [];
    document.getElementById("support-messages").replaceChildren(...supportMessages.map(supportMessageCard));
    document.getElementById("support-empty").hidden = supportMessages.length !== 0;
  }

  function init() {
    setupTabs();
    refresh().catch((error) => {
      console.error(error);
      alertRegion.hidden = false;
      alertRegion.replaceChildren(alertBox({
        variant: "danger",
        title: "Moderation data unavailable",
        message: error?.message || "The moderation console could not be loaded.",
      }));
    });
  }
}
