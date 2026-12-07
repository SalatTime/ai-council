const pageTitles = {
  home: "الرئيسية",
  council: "غرفة المجلس",
  engines: "المحركات",
  quota: "الحصص المجانية",
  activity: "سجل النشاط",
  settings: "الإعدادات",
};

const root = document.documentElement;
const titleNode = document.getElementById("current-page-title");
const screens = Array.from(document.querySelectorAll("[data-screen-view]"));
const navigationButtons = Array.from(document.querySelectorAll("[data-screen]"));
const moreMenu = document.getElementById("mobile-more-menu");
const moreToggle = document.getElementById("mobile-more-toggle");
const toastRegion = document.getElementById("toast-region");

// Council SSE state
let councilEventSource = null;
let councilSessionActive = false;

function showToast(message) {
  if (!toastRegion) return;
  toastRegion.replaceChildren();
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.setAttribute("role", "status");
  toast.textContent = message;
  toastRegion.append(toast);
  window.setTimeout(() => {
    if (toast.parentNode === toastRegion) toastRegion.replaceChildren();
  }, 2600);
}

function setActiveScreen(screenName) {
  if (!Object.prototype.hasOwnProperty.call(pageTitles, screenName)) return;

  screens.forEach((screen) => {
    screen.hidden = screen.dataset.screenView !== screenName;
  });

  navigationButtons.forEach((button) => {
    const active = button.dataset.screen === screenName;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });

  if (titleNode) titleNode.textContent = pageTitles[screenName];
  if (moreMenu) moreMenu.hidden = true;
  if (moreToggle) moreToggle.setAttribute("aria-expanded", "false");

  try {
    window.history.replaceState(null, "", "#" + screenName);
  } catch {
    // Navigation remains functional when history state is unavailable.
  }
  window.scrollTo({ top: 0, behavior: "auto" });
}

navigationButtons.forEach((button) => {
  button.addEventListener("click", () => {
    if (button.dataset.screen) setActiveScreen(button.dataset.screen);
  });
});

if (moreToggle && moreMenu) {
  moreToggle.setAttribute("aria-expanded", "false");
  moreToggle.addEventListener("click", () => {
    moreMenu.hidden = !moreMenu.hidden;
    moreToggle.setAttribute("aria-expanded", String(!moreMenu.hidden));
  });

  document.addEventListener("click", (event) => {
    if (moreMenu.hidden) return;
    if (moreMenu.contains(event.target) || moreToggle.contains(event.target)) return;
    moreMenu.hidden = true;
    moreToggle.setAttribute("aria-expanded", "false");
  });
}

function applyTheme(theme) {
  const value = theme === "dark" ? "dark" : "light";
  root.dataset.theme = value;
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute("content", value === "dark" ? "#111522" : "#f4f6fb");
  try {
    window.localStorage.setItem("ai-council-theme", value);
  } catch {
    // Theme still applies for the current page if storage is unavailable.
  }
}

try {
  const savedTheme = window.localStorage.getItem("ai-council-theme");
  if (savedTheme === "dark" || savedTheme === "light") applyTheme(savedTheme);
} catch {
  // Keep the default light theme.
}

function toggleTheme() {
  applyTheme(root.dataset.theme === "dark" ? "light" : "dark");
}

document.querySelectorAll(".theme-toggle, #settings-theme").forEach((button) => {
  button.addEventListener("click", toggleTheme);
});

const draftInput = document.getElementById("draft-prompt");
const draftCount = document.getElementById("draft-count");
const draftFeedback = document.getElementById("draft-feedback");
const saveDraftButton = document.getElementById("save-draft");
const clearDraftButton = document.getElementById("clear-draft");
const draftStorageKey = "ai-council-local-draft-v1";

function updateDraftCount() {
  if (!draftInput || !draftCount) return;
  draftCount.textContent = draftInput.value.length.toLocaleString("ar") + " / 12,000";
}

if (draftInput) {
  try {
    draftInput.value = window.localStorage.getItem(draftStorageKey) || "";
  } catch {
    if (draftFeedback) draftFeedback.textContent = "التخزين المحلي غير متاح في هذا المتصفح.";
  }
  draftInput.addEventListener("input", updateDraftCount);
  updateDraftCount();
}

if (saveDraftButton && draftInput) {
  saveDraftButton.addEventListener("click", () => {
    const value = draftInput.value.trim();
    if (!value) {
      if (draftFeedback) draftFeedback.textContent = "اكتب مسودة قبل الحفظ.";
      return;
    }
    try {
      window.localStorage.setItem(draftStorageKey, draftInput.value);
      if (draftFeedback) draftFeedback.textContent = "حُفظت المسودة على هذا الجهاز فقط.";
      showToast("تم حفظ المسودة محليًا. لم يتم إرسالها.");
    } catch {
      if (draftFeedback) draftFeedback.textContent = "تعذر الحفظ المحلي. قد تكون مساحة التخزين معطلة.";
    }
  });
}

if (clearDraftButton && draftInput) {
  clearDraftButton.addEventListener("click", () => {
    draftInput.value = "";
    updateDraftCount();
    try {
      window.localStorage.removeItem(draftStorageKey);
    } catch {
      // The visible draft is still cleared in the current page.
    }
    if (draftFeedback) draftFeedback.textContent = "تم مسح المسودة من الشاشة والتخزين المحلي.";
  });
}

const providerSearch = document.getElementById("provider-search");
const providerCards = Array.from(document.querySelectorAll("[data-provider-card]"));
const emptyProviderState = document.getElementById("provider-empty");
const providerFilterButtons = Array.from(document.querySelectorAll("[data-provider-filter]"));
let providerFilter = "all";

function filterProviders() {
  const query = providerSearch ? providerSearch.value.trim().toLocaleLowerCase() : "";
  let visibleCount = 0;

  providerCards.forEach((card) => {
    const matchesQuery = !query || card.textContent.toLocaleLowerCase().includes(query) ||
      (card.dataset.name || "").toLocaleLowerCase().includes(query);
    const matchesFilter = providerFilter === "all" || card.querySelector(".status-risk") !== null;
    const visible = matchesQuery && matchesFilter;
    card.hidden = !visible;
    if (visible) visibleCount += 1;
  });

  if (emptyProviderState) emptyProviderState.hidden = visibleCount !== 0;
}

if (providerSearch) providerSearch.addEventListener("input", filterProviders);
providerFilterButtons.forEach((button) => {
  button.addEventListener("click", () => {
    providerFilter = button.dataset.providerFilter || "all";
    providerFilterButtons.forEach((item) => item.classList.toggle("is-selected", item === button));
    filterProviders();
  });
});

const initialScreen = window.location.hash.replace("#", "");
setActiveScreen(Object.prototype.hasOwnProperty.call(pageTitles, initialScreen) ? initialScreen : "home");

// Initialize council UI when council screen is shown
document.addEventListener("DOMContentLoaded", initCouncilUI);

function initCouncilUI() {
  const startButton = document.getElementById("start-council");
  const cancelButton = document.getElementById("cancel-council");
  const draftInput = document.getElementById("draft-prompt");

  if (startButton) {
    startButton.addEventListener("click", startCouncilSession);
  }
  if (cancelButton) {
    cancelButton.addEventListener("click", cancelCouncilSession);
  }
}

async function startCouncilSession() {
  const draftInput = document.getElementById("draft-prompt");
  const prompt = draftInput?.value?.trim();
  if (!prompt) {
    showToast("اكتب سؤالك أولاً قبل بدء الجلسة.");
    return;
  }

  const startButton = document.getElementById("start-council");
  const cancelButton = document.getElementById("cancel-council");
  const statusBadge = document.getElementById("council-status-badge");
  const stagesContainer = document.getElementById("council-stages");
  const finalAnswer = document.getElementById("council-final-answer");

  // Reset UI
  if (stagesContainer) stagesContainer.innerHTML = "";
  if (finalAnswer) finalAnswer.hidden = true;
  if (finalAnswer) {
    const textEl = finalAnswer.querySelector(".final-answer-text");
    if (textEl) textEl.textContent = "";
  }
  if (statusBadge) {
    statusBadge.textContent = "جاري الاتصال...";
    statusBadge.className = "status-chip status-warning";
  }
  if (startButton) startButton.disabled = true;
  if (cancelButton) cancelButton.hidden = false;

  councilSessionActive = true;

  try {
    // Use relative URL for same-origin; in production this would be the Worker URL
    const url = "/v1/council/stream";
    // Obtain OIDC token via secure auth token provider (never hardcoded)
    const token = (window.aiCouncilAuthTokenProvider && typeof window.aiCouncilAuthTokenProvider.getToken === "function")
      ? await window.aiCouncilAuthTokenProvider.getToken()
      : null;
    const headers = {
      "content-type": "application/json",
    };
    if (token) {
      headers.authorization = "Bearer " + token;
    }
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        prompt,
        dataClassification: "PUBLIC",
      }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: "REQUEST_FAILED" }));
      throw new Error(error.error || `HTTP ${response.status}`);
    }

    if (statusBadge) {
      statusBadge.textContent = "الجلسة نشطة";
      statusBadge.className = "status-chip";
      statusBadge.style.background = "var(--green-soft)";
      statusBadge.style.color = "var(--green)";
    }

    // Process SSE stream
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n\n");
      buffer = lines.pop() || "";

      for (const frame of lines) {
        if (!frame.trim()) continue;
        handleSSEFrame(frame, stagesContainer, finalAnswer);
      }
    }

    // Process any remaining buffer
    if (buffer.trim()) {
      handleSSEFrame(buffer, stagesContainer, finalAnswer);
    }

  } catch (error) {
    showToast("فشل بدء الجلسة: " + error.message);
    if (statusBadge) {
      statusBadge.textContent = "خطأ في الاتصال";
      statusBadge.className = "status-chip status-risk";
    }
  } finally {
    if (startButton) startButton.disabled = false;
    if (cancelButton) cancelButton.hidden = true;
    councilSessionActive = false;
  }
}

function handleSSEFrame(frame, stagesContainer, finalAnswer) {
  const eventMatch = frame.match(/^event: (.+)$/m);
  const dataMatch = frame.match(/^data: (.+)$/m);

  const event = eventMatch?.[1];
  const data = dataMatch ? JSON.parse(dataMatch[1]) : null;

  if (!event) return;

  switch (event) {
    case "session":
      console.log("Council session started:", data);
      break;

    case "stage":
      if (data.status === "started") {
        addStageToUI(stagesContainer, data.id, data.label, "started");
      } else if (data.status === "completed") {
        updateStageInUI(stagesContainer, data.id, data);
      }
      break;

    case "done":
      if (finalAnswer) {
        finalAnswer.hidden = false;
        const textEl = finalAnswer.querySelector(".final-answer-text");
        if (textEl) textEl.textContent = data.answer || "";
      }
      break;

    case "error":
      console.error("Council error:", data);
      showToast("خطأ في المرحلة " + (data.failedStage || "غير معروفة") + ": " + data.code);
      if (stagesContainer) {
        const errorDiv = document.createElement("div");
        errorDiv.className = "stage-error";
        errorDiv.textContent = "⚠ " + data.code + (data.failedStage ? " (المرحلة: " + data.failedStage + ")" : "");
        errorDiv.style.color = "var(--red)";
        errorDiv.style.padding = "8px";
        errorDiv.style.borderRadius = "8px";
        errorDiv.style.background = "var(--red-soft)";
        stagesContainer.appendChild(errorDiv);
      }
      break;
  }
}

function addStageToUI(container, stageId, label, status) {
  if (!container) return;

  const stageDiv = document.createElement("div");
  stageDiv.className = "council-stage-item";
  stageDiv.dataset.stageId = stageId;
  stageDiv.innerHTML = `
    <div class="stage-header">
      <span class="stage-badge">${getStageNumber(stageId)}</span>
      <span class="stage-label">${label}</span>
      <span class="stage-status status-${status}">${getStatusText(status)}</span>
    </div>
    <div class="stage-content" hidden></div>
  `;
  container.appendChild(stageDiv);
}

function updateStageInUI(container, stageId, data) {
  if (!container) return;

  const stageDiv = container.querySelector(`[data-stage-id="${stageId}"]`);
  if (!stageDiv) return;

  const statusEl = stageDiv.querySelector(".stage-status");
  const contentEl = stageDiv.querySelector(".stage-content");

  if (statusEl) {
    statusEl.textContent = "مكتمل";
    statusEl.className = "stage-status status-completed";
  }
  if (contentEl) {
    contentEl.hidden = false;
    contentEl.innerHTML = `
      <div class="stage-engine">
        <span class="engine-label">المحرك:</span>
        <span class="engine-value">${data.engine?.providerId || "غير معروف"} / ${data.engine?.modelId || "غير معروف"}</span>
      </div>
      <div class="stage-usage">
        <span class="usage-label">الاستخدام:</span>
        <span class="usage-value">${data.usage?.inputTokens || 0} في / ${data.usage?.outputTokens || 0} خرج</span>
      </div>
      <div class="stage-answer">${data.answer || ""}</div>
    `;
  }
}

function getStageNumber(stageId) {
  const stages = ["analysis", "critique", "alternative", "answer"];
  const index = stages.indexOf(stageId);
  return index >= 0 ? String(index + 1).padStart(2, "0") : "??";
}

function getStatusText(status) {
  const texts = {
    started: "جاري...",
    completed: "مكتمل",
  };
  return texts[status] || status;
}

function cancelCouncilSession() {
  if (councilEventSource) {
    councilEventSource.close();
    councilEventSource = null;
  }
  councilSessionActive = false;

  const startButton = document.getElementById("start-council");
  const cancelButton = document.getElementById("cancel-council");
  const statusBadge = document.getElementById("council-status-badge");

  if (startButton) startButton.disabled = false;
  if (cancelButton) cancelButton.hidden = true;
  if (statusBadge) {
    statusBadge.textContent = "ملغاة";
    statusBadge.className = "status-chip status-muted";
  }
  showToast("تم إلغاء الجلسة.");
}
