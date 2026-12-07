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
let councilAbortController = null;
let councilSessionId = 0;
let councilSessionPrompt = "";
let councilCompletedStages = [];

// Session recovery constants
const SESSION_STORAGE_KEY = "ai-council-session-recovery-v1";
const MAX_RECONNECT_ATTEMPTS = 3;
const RECONNECT_DELAY_MS = 1000;

// Session recovery: persist non-sensitive session metadata
function saveSessionRecovery(sessionId, prompt, completedStages) {
  try {
    const recovery = {
      sessionId,
      prompt,
      completedStages: completedStages || [],
      savedAt: Date.now(),
    };
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(recovery));
  } catch {
    // sessionStorage may be unavailable (private browsing, etc.)
  }
}

// Session recovery: load saved session metadata
function loadSessionRecovery() {
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const recovery = JSON.parse(raw);
    // Only recover sessions saved within the last 5 minutes
    if (Date.now() - recovery.savedAt > 5 * 60 * 1000) {
      clearSessionRecovery();
      return null;
    }
    return recovery;
  } catch {
    clearSessionRecovery();
    return null;
  }
}

// Session recovery: clear saved session metadata
function clearSessionRecovery() {
  try {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

// Session recovery: check if a session can be resumed
function canResumeSession() {
  const recovery = loadSessionRecovery();
  if (!recovery) return false;
  // Only resume if there are completed stages (partial progress)
  return recovery.completedStages && recovery.completedStages.length > 0;
}

// Reconnection with idempotency check
async function reconnectCouncilSession(sessionId, prompt, attempt) {
  if (attempt >= MAX_RECONNECT_ATTEMPTS) {
    showToast("تعذر إعادة الاتصال بعد " + MAX_RECONNECT_ATTEMPTS + " محاولات.");
    return false;
  }
  // Wait before reconnecting
  await new Promise((resolve) => setTimeout(resolve, RECONNECT_DELAY_MS * (attempt + 1)));
  // Check if session is still active
  if (!councilSessionActive) return false;
  // Attempt reconnection by restarting the session
  // Note: This creates a new session, not a resume (server must support resume)
  return true;
}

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

  // Increment session ID for stale session guard
  councilSessionId += 1;
  const currentSessionId = councilSessionId;

  // Create AbortController for fetch cancellation
  councilAbortController = new AbortController();
  const signal = councilAbortController.signal;

  councilSessionActive = true;
  councilSessionPrompt = prompt;
  councilCompletedStages = [];
  councilSessionId += 1;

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
      signal,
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
      // Check for abort signal before reading
      if (signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n\n");
      buffer = lines.pop() || "";

      for (const frame of lines) {
        if (!frame.trim()) continue;
        // Stale session guard: ignore frames from previous sessions
        if (currentSessionId !== councilSessionId) {
          return;
        }
        handleSSEFrame(frame, stagesContainer, finalAnswer, currentSessionId);
      }
    }

    // Process any remaining buffer
    if (buffer.trim() && currentSessionId === councilSessionId) {
      handleSSEFrame(buffer, stagesContainer, finalAnswer, currentSessionId);
    }

  } catch (error) {
    // Ignore AbortError - it's expected when user cancels
    if (error.name === "AbortError" || error.name === "DOMException") {
      if (statusBadge) {
        statusBadge.textContent = "ملغاة";
        statusBadge.className = "status-chip status-muted";
      }
    } else {
      showToast("فشل بدء الجلسة: " + error.message);
      if (statusBadge) {
        statusBadge.textContent = "خطأ في الاتصال";
        statusBadge.className = "status-chip status-risk";
      }
    }
  } finally {
    if (startButton) startButton.disabled = false;
    if (cancelButton) cancelButton.hidden = true;
    councilSessionActive = false;
    councilAbortController = null;
  }
}

function handleSSEFrame(frame, stagesContainer, finalAnswer, sessionId) {
  // Stale session guard
  if (sessionId !== councilSessionId) {
    return;
  }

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
        // Track completed stages for session recovery
        if (data.id && !councilCompletedStages.includes(data.id)) {
          councilCompletedStages.push(data.id);
          saveSessionRecovery(councilSessionId, councilSessionPrompt, councilCompletedStages);
        }
      }
      break;

    case "done":
      if (finalAnswer) {
        finalAnswer.hidden = false;
        const textEl = finalAnswer.querySelector(".final-answer-text");
        if (textEl) textEl.textContent = data.answer || "";
      }
      // Clear session recovery on successful completion
      clearSessionRecovery();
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

  const headerDiv = document.createElement("div");
  headerDiv.className = "stage-header";

  const badgeSpan = document.createElement("span");
  badgeSpan.className = "stage-badge";
  badgeSpan.textContent = getStageNumber(stageId);

  const labelSpan = document.createElement("span");
  labelSpan.className = "stage-label";
  labelSpan.textContent = label;

  const statusSpan = document.createElement("span");
  statusSpan.className = "stage-status status-" + status;
  statusSpan.textContent = getStatusText(status);

  headerDiv.appendChild(badgeSpan);
  headerDiv.appendChild(labelSpan);
  headerDiv.appendChild(statusSpan);

  const contentDiv = document.createElement("div");
  contentDiv.className = "stage-content";
  contentDiv.hidden = true;

  stageDiv.appendChild(headerDiv);
  stageDiv.appendChild(contentDiv);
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
    contentEl.replaceChildren();

    const engineDiv = document.createElement("div");
    engineDiv.className = "stage-engine";

    const engineLabel = document.createElement("span");
    engineLabel.className = "engine-label";
    engineLabel.textContent = "المحرك:";

    const engineValue = document.createElement("span");
    engineValue.className = "engine-value";
    const providerId = data.engine?.providerId || "غير معروف";
    const modelId = data.engine?.modelId || "غير معروف";
    engineValue.textContent = providerId + " / " + modelId;

    engineDiv.appendChild(engineLabel);
    engineDiv.appendChild(engineValue);

    const usageDiv = document.createElement("div");
    usageDiv.className = "stage-usage";

    const usageLabel = document.createElement("span");
    usageLabel.className = "usage-label";
    usageLabel.textContent = "الاستخدام:";

    const usageValue = document.createElement("span");
    usageValue.className = "usage-value";
    const inputTokens = data.usage?.inputTokens || 0;
    const outputTokens = data.usage?.outputTokens || 0;
    usageValue.textContent = inputTokens + " في / " + outputTokens + " خرج";

    usageDiv.appendChild(usageLabel);
    usageDiv.appendChild(usageValue);

    const answerDiv = document.createElement("div");
    answerDiv.className = "stage-answer";
    answerDiv.textContent = data.answer || "";

    contentEl.appendChild(engineDiv);
    contentEl.appendChild(usageDiv);
    contentEl.appendChild(answerDiv);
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
  if (councilAbortController) {
    councilAbortController.abort();
    councilAbortController = null;
  }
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
