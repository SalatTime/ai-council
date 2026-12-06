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
  if (window.AICouncilTelemetry) window.AICouncilTelemetry.capture("screen opened", { screen: screenName });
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
  const nextTheme = root.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(nextTheme);
  if (window.AICouncilTelemetry) window.AICouncilTelemetry.capture("theme changed", { theme: nextTheme });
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
      if (window.AICouncilTelemetry) window.AICouncilTelemetry.capture("draft saved locally");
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
    if (window.AICouncilTelemetry) window.AICouncilTelemetry.capture("draft cleared locally");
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
if (window.AICouncilTelemetry) window.AICouncilTelemetry.capture("app opened");
