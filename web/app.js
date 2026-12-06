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
  draftCount.textContent = draftInput.value.length.toLocaleString("ar") + " / 4,000";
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

const councilPrompt = document.getElementById("draft-prompt");
const publicConfirmation = document.getElementById("public-data-confirm");
const startCouncilButton = document.getElementById("start-council");
const cancelCouncilButton = document.getElementById("cancel-council");
const councilStatus = document.getElementById("council-run-status");
const councilFeedback = document.getElementById("council-session-feedback");
const councilConnectionChip = document.getElementById("council-connection-chip");
const councilConnectionTitle = document.getElementById("council-connection-title");
const councilConnectionDescription = document.getElementById("council-connection-description");
const councilRunway = document.getElementById("council-runway");
const councilElapsed = document.getElementById("council-elapsed");
const councilCompletedCount = document.getElementById("council-completed-count");
const councilLastEvent = document.getElementById("council-last-event");
const councilOutput = document.getElementById("council-output");
const councilAnswer = document.getElementById("council-answer");
const councilOutputStatus = document.getElementById("council-output-status");
const authStatusValue = document.getElementById("auth-status-value");
const authStatusDescription = document.getElementById("auth-status-description");
const authFeedback = document.getElementById("auth-feedback");
const authLoginButton = document.getElementById("auth-login");
const authLogoutButton = document.getElementById("auth-logout");
const councilStageNodes = new Map(
  Array.from(document.querySelectorAll("[data-council-stage]"))
    .map((node) => [node.dataset.councilStage, node])
);
const councilOrbStageSelectors = {
  analysis: ".node-a",
  critique: ".node-c",
  alternative: ".node-b",
  answer: ".node-d"
};
const councilOrbStages = new Map(
  Object.entries(councilOrbStageSelectors).map(([id, selector]) => [
    id,
    document.querySelector(".council-orbit " + selector)
  ])
);
const homeStageLiveLabel = document.getElementById("home-stage-live-label");
const homeOrbCoreState = document.querySelector(".orbit-core .core-state");
let councilAbortController = null;
let councilRunning = false;
let councilSessionStarted = false;
let councilMetricsStartedAt = null;
let councilMetricsTimer = null;
const councilCompletedStages = new Set();

const councilStageNames = {
  analysis: "التحليل المستقل",
  critique: "النقد وكشف الثغرات",
  alternative: "البدائل والاحتمالات",
  answer: "تركيب الإجابة"
};

const councilErrorMessages = {
  COUNCIL_API_DISABLED: "نقطة اتصال المجلس غير مفعّلة في هذا البناء.",
  COUNCIL_API_CONFIGURATION_INVALID: "إعداد عنوان خادم المجلس غير صالح.",
  AUTH_NOT_CONFIGURED: "مصادقة Auth0 لم تُربط بعد.",
  AUTH0_NOT_CONFIGURED: "لم تُضبط بيانات Auth0 لهذا البناء بعد.",
  AUTH0_LOGIN_REQUIRED: "انتهت صلاحية رمز الدخول أو لا تتوفر جلسة صالحة. سجّل الدخول مجددًا.",
  AUTH0_LOGIN_FAILED: "لم تكتمل عملية الدخول. تحقق من رابط الرجوع في Auth0 ثم أعد المحاولة.",
  AUTH0_LOGOUT_FAILED: "تعذر تنفيذ تسجيل الخروج المحلي.",
  AUTH0_TOKEN_UNAVAILABLE: "لم يتوفر رمز دخول صالح لمدة كافية. سجّل الدخول مجددًا.",
  AUTH0_CREDENTIALS_UNAVAILABLE: "تعذر الوصول إلى مخزن بيانات اعتماد Android الآمن.",
  AUTH0_SECURE_STORAGE_FAILED: "تعذر حفظ بيانات الدخول المشفرة على الجهاز؛ لم نفعّل الجلسة.",
  AUTH0_LOGIN_IN_PROGRESS: "توجد عملية تسجيل دخول جارية بالفعل.",
  AUTH_TOKEN_UNAVAILABLE: "تعذر الحصول على رمز دخول صالح. أوقفنا الإرسال.",
  AUTH_REQUIRED: "انتهت جلسة الدخول أو الرمز غير صالح. سجّل الدخول مجددًا.",
  ACCESS_DENIED: "هذا الحساب غير مصرح له باستخدام المجلس.",
  COUNCIL_NOT_READY: "الخادم التجريبي أو مخطط قاعدة البيانات غير جاهز.",
  COUNCIL_NETWORK_UNAVAILABLE: "تعذر الوصول إلى خادم المجلس. لم تتم إعادة المحاولة.",
  COUNCIL_STREAM_INTERRUPTED: "انقطع تدفق الجلسة. لم تتم إعادة أي مرحلة.",
  COUNCIL_STREAM_INCOMPLETE: "انتهى الاتصال قبل وصول نتيجة مكتملة.",
  PUBLIC_CONFIRMATION_REQUIRED: "يجب تأكيد أن السؤال عام قبل الإرسال.",
  INVALID_PROMPT: "اكتب سؤالًا من 1 إلى 4,000 حرف.",
  CANCELLED: "أوقفنا عرض الجلسة محليًا. الطلب الذي أُرسل بالفعل إلى مزوّد قد يكتمل ويُحتسب من الحصة.",
  NO_ELIGIBLE_FREE_PROVIDER: "لا يوجد محرك مجاني مؤهل حاليًا.",
  BILLING_RISK: "أوقف المجلس الإرسال بسبب عدم اكتمال التحقق من الفوترة."
};

function setCouncilFeedback(message, kind = "muted") {
  if (!councilFeedback) return;
  councilFeedback.textContent = message;
  councilFeedback.dataset.kind = kind;
}

function updateCouncilAvailability() {
  if (!startCouncilButton) return;
  const available = Boolean(
    window.AICouncilStream &&
    typeof window.AICouncilStream.isAvailable === "function" &&
    window.AICouncilStream.isAvailable()
  );
  const confirmed = Boolean(publicConfirmation && publicConfirmation.checked);
  const hasPrompt = Boolean(councilPrompt && councilPrompt.value.trim().length > 0);
  startCouncilButton.disabled = councilRunning || !available || !confirmed || !hasPrompt;

  if (councilRunning) return;
  if (!available) {
    const endpointReady = Boolean(
      window.AICouncilStream &&
      typeof window.AICouncilStream.isConfigured === "function" &&
      window.AICouncilStream.isConfigured()
    );
    const auth = window.AICouncilAuth;
    const authReady = Boolean(auth && typeof auth.isConfigured === "function" && auth.isConfigured());
    const authenticated = Boolean(authReady && typeof auth.isAuthenticated === "function" && auth.isAuthenticated());

    if (councilConnectionChip) {
      councilConnectionChip.textContent = !endpointReady
        ? "بانتظار Staging"
        : !authReady
          ? "بانتظار Auth0"
          : !authenticated
            ? "سجّل الدخول"
            : "التحقق من الجلسة";
    }
    if (councilConnectionTitle) {
      councilConnectionTitle.textContent = !endpointReady
        ? "عنوان الخادم التجريبي غير مهيأ"
        : !authReady
          ? "مصادقة Auth0 غير مهيأة"
          : !authenticated
            ? "سجّل الدخول قبل بدء المداولة"
            : "جلسة الدخول لم تجتز فحص الصلاحية بعد";
    }
    if (councilConnectionDescription) {
      councilConnectionDescription.textContent =
        "لا يبدأ الإرسال إلا عند اكتمال إعداد HTTPS وAuth0 ووجود رمز دخول صالح لمدة كافية، مع تأكيد أن السؤال عام.";
    }
  } else {
    if (councilConnectionChip) councilConnectionChip.textContent = "المصادقة متاحة";
    if (councilConnectionTitle) councilConnectionTitle.textContent = "الخادم ومزود الهوية مهيآن";
    if (councilConnectionDescription) {
      councilConnectionDescription.textContent =
        "لن يبدأ الطلب إلا بعد تأكيد التصنيف العام والضغط على زر بدء المداولة.";
    }
  }
}

function councilMonotonicNow() {
  return window.performance && typeof window.performance.now === "function"
    ? window.performance.now()
    : Date.now();
}

function updateCouncilMetrics() {
  if (councilElapsed && councilMetricsStartedAt !== null) {
    const seconds = Math.floor(Math.max(0, councilMonotonicNow() - councilMetricsStartedAt) / 1000);
    const minutes = Math.floor(seconds / 60).toString().padStart(2, "0");
    const remainder = (seconds % 60).toString().padStart(2, "0");
    councilElapsed.textContent = minutes + ":" + remainder;
  }
  if (councilCompletedCount) {
    councilCompletedCount.textContent = councilCompletedStages.size + " / 4";
  }
}

function setCouncilLastEvent(message) {
  if (councilLastEvent) councilLastEvent.textContent = message;
}

function startCouncilMetrics() {
  if (councilMetricsTimer !== null) window.clearInterval(councilMetricsTimer);
  councilCompletedStages.clear();
  councilMetricsStartedAt = councilMonotonicNow();
  updateCouncilMetrics();
  councilMetricsTimer = window.setInterval(updateCouncilMetrics, 1000);
}

function stopCouncilMetrics(lastEvent) {
  if (councilMetricsTimer !== null) window.clearInterval(councilMetricsTimer);
  councilMetricsTimer = null;
  updateCouncilMetrics();
  if (lastEvent) setCouncilLastEvent(lastEvent);
}

function resetCouncilStages() {
  stopCouncilMetrics();
  councilMetricsStartedAt = null;
  councilCompletedStages.clear();
  if (councilElapsed) councilElapsed.textContent = "00:00";
  if (councilCompletedCount) councilCompletedCount.textContent = "0 / 4";
  setCouncilLastEvent("بانتظار الخادم");
  councilSessionStarted = false;
  for (const [id, node] of councilStageNodes) {
    node.dataset.status = "pending";
    node.removeAttribute("aria-current");
    const status = node.querySelector("small");
    if (status) status.textContent = "بانتظار حدث الخادم";
  }
  for (const id of councilOrbStages.keys()) setOrbStageStatus(id, "pending");
  setOrbCouncilState("STANDBY", "وضع الاستعداد الآمن");
}
function setOrbStageStatus(id, status) {
  const node = councilOrbStages.get(id);
  if (!node) return;
  node.classList.toggle("is-active", status === "active");
  node.classList.toggle("is-complete", status === "complete");
  node.classList.toggle("is-failed", status === "failed");
  node.dataset.status = status;
}

function setOrbCouncilState(state, label) {
  if (homeOrbCoreState) homeOrbCoreState.textContent = state;
  if (homeStageLiveLabel && label) {
    const indicator = homeStageLiveLabel.querySelector("i");
    homeStageLiveLabel.textContent = label;
    if (indicator) homeStageLiveLabel.prepend(indicator);
  }
}


function setCouncilStageStatus(id, status, detail) {
  const node = councilStageNodes.get(id);
  if (!node) return;
  node.dataset.status = status;
  if (status === "active") node.setAttribute("aria-current", "step");
  else node.removeAttribute("aria-current");
  const label = node.querySelector("small");
  if (label) label.textContent = detail;
}

function councilEngineLabel(engine) {
  if (!engine || typeof engine !== "object") return "";
  const parts = [engine.providerId, engine.modelId].filter(
    (value) => typeof value === "string" && value.length > 0 && value.length <= 120
  );
  return parts.join(" · ");
}

function handleCouncilEvent(name, data) {
  if (name === "session") {
    councilSessionStarted = true;
    startCouncilMetrics();
    setCouncilLastEvent("قبل الخادم الجلسة");
    if (councilStatus) councilStatus.textContent = "بدأت الجلسة · أربع مراحل";
    setOrbCouncilState("LIVE", "جلسة نشطة · تدفق حقيقي");
    if (councilConnectionChip) councilConnectionChip.textContent = "جلسة نشطة";
    if (councilConnectionTitle) councilConnectionTitle.textContent = "استقبل الخادم الجلسة";
    if (councilConnectionDescription) {
      councilConnectionDescription.textContent =
        "بدأ التنفيذ الفعلي. ستتغير المؤشرات فقط عند وصول أحداث المراحل من الخادم.";
    }
    if (councilRunway) councilRunway.setAttribute("aria-busy", "true");
    setCouncilFeedback("تم قبول الجلسة من الخادم. ننتظر المرحلة الأولى.", "active");
    return;
  }

  if (name === "stage") {
    const label = councilStageNames[data.id] || "مرحلة المجلس";
    if (data.status === "started") {
      setCouncilLastEvent("بدأت: " + label);
      setCouncilStageStatus(data.id, "active", "جارٍ التنفيذ فعليًا");
      setOrbStageStatus(data.id, "active");
      if (councilStatus) councilStatus.textContent = "جارٍ: " + label;
      setCouncilFeedback("بدأت مرحلة " + label + ".", "active");
    } else if (data.status === "completed") {
      councilCompletedStages.add(data.id);
      updateCouncilMetrics();
      setCouncilLastEvent("اكتملت: " + label);
      const engineLabel = councilEngineLabel(data.engine);
      setCouncilStageStatus(
        data.id,
        "complete",
        engineLabel ? "اكتملت · " + engineLabel : "اكتملت المرحلة"
      );
      setOrbStageStatus(data.id, "complete");
      if (councilStatus) councilStatus.textContent = "اكتملت: " + label;
      setCouncilFeedback(
        "اكتملت " + label + (engineLabel ? " عبر " + engineLabel : "") + ".",
        "complete"
      );
    }
    return;
  }

  if (name === "error") {
    councilSessionStarted = false;
    stopCouncilMetrics("توقف آمن من الخادم");
    const code = typeof data.code === "string" ? data.code : "COUNCIL_STREAM_FAILED";
    if (data.failedStage && councilStageNodes.has(data.failedStage)) {
      setCouncilStageStatus(data.failedStage, "failed", "توقفت المرحلة · بلا إعادة محاولة");
    }
    if (councilStatus) councilStatus.textContent = "توقفت الجلسة";
    setOrbCouncilState("HALTED", "توقفت الجلسة بأمان");
    if (councilConnectionChip) councilConnectionChip.textContent = "توقف آمن";
    setCouncilFeedback(councilErrorMessages[code] || ("توقفت الجلسة: " + code), "error");
    return;
  }

  if (name === "done") {
    councilSessionStarted = false;
    stopCouncilMetrics("اكتملت المداولة");
    if (councilAnswer) councilAnswer.textContent = data.answer;
    if (councilOutput) councilOutput.hidden = false;
    if (councilOutputStatus) {
      councilOutputStatus.textContent = data.providerDiversity === "not_guaranteed"
        ? "تعدد المزودين غير مضمون"
        : "اكتملت";
    }
    if (councilStatus) councilStatus.textContent = "اكتملت المداولة";
    setOrbCouncilState("COMPLETE", "اكتملت المداولة");
    if (councilConnectionChip) councilConnectionChip.textContent = "جلسة مكتملة";
    if (councilRunway) councilRunway.setAttribute("aria-busy", "false");
    setCouncilFeedback("اكتملت المراحل الأربع ووصلت الإجابة النهائية من الخادم.", "complete");
  }
}

function setCouncilRunning(running) {
  councilRunning = running;
  if (startCouncilButton) {
    startCouncilButton.hidden = running;
  }
  if (cancelCouncilButton) cancelCouncilButton.hidden = !running;
  if (councilRunway) councilRunway.setAttribute("aria-busy", running ? "true" : "false");
  if (!running) {
    councilAbortController = null;
    updateCouncilAvailability();
  }
}

if (councilPrompt) {
  councilPrompt.addEventListener("input", updateCouncilAvailability);
}
if (publicConfirmation) {
  publicConfirmation.addEventListener("change", updateCouncilAvailability);
}
function setAuthFeedback(message, kind = "muted") {
  if (!authFeedback) return;
  authFeedback.textContent = message;
  authFeedback.dataset.kind = kind;
}

async function refreshAuthStatus() {
  const auth = window.AICouncilAuth;
  const configured = Boolean(auth && typeof auth.isConfigured === "function" && auth.isConfigured());

  if (!configured) {
    if (authStatusValue) authStatusValue.textContent = "غير مهيأة";
    if (authStatusDescription) authStatusDescription.textContent = "يلزم إعداد Auth0 Native وبيانات التطبيق العامة في البناء.";
    if (authLoginButton) authLoginButton.disabled = true;
    if (authLogoutButton) authLogoutButton.disabled = true;
    updateCouncilAvailability();
    return;
  }

  if (authLoginButton) authLoginButton.disabled = true;
  if (authLogoutButton) authLogoutButton.disabled = true;

  try {
    const status = await auth.getStatus();
    const authenticated = status && status.configured === true && status.authenticated === true;
    if (authStatusValue) authStatusValue.textContent = authenticated ? "مسجل الدخول" : "يلزم تسجيل الدخول";
    if (authStatusDescription) {
      authStatusDescription.textContent = authenticated
        ? "رمز الدخول محفوظ مشفرًا على الجهاز وصالح لمدة كافية لبدء الجلسة."
        : "لا توجد جلسة محلية صالحة. سجّل الدخول عبر صفحة Auth0 الآمنة.";
    }
    if (authLoginButton) authLoginButton.disabled = authenticated;
    if (authLogoutButton) authLogoutButton.disabled = !authenticated;
    setAuthFeedback(
      authenticated
        ? "المصادقة جاهزة. لا ينتقل رمز الدخول إلى التخزين المحلي للواجهة."
        : "سجّل الدخول قبل بدء أي مداولة.",
      authenticated ? "complete" : "muted"
    );
  } catch {
    if (authStatusValue) authStatusValue.textContent = "تعذر التحقق";
    if (authStatusDescription) authStatusDescription.textContent = "لم نتمكن من قراءة حالة المصادقة الآمنة.";
    if (authLoginButton) authLoginButton.disabled = false;
    if (authLogoutButton) authLogoutButton.disabled = true;
    setAuthFeedback("تعذر التحقق من الجلسة. أعد المحاولة دون مشاركة أي رمز.", "error");
  }
  updateCouncilAvailability();
}

if (authLoginButton) {
  authLoginButton.addEventListener("click", async () => {
    const auth = window.AICouncilAuth;
    if (!auth || !auth.isConfigured()) {
      await refreshAuthStatus();
      return;
    }
    authLoginButton.disabled = true;
    setAuthFeedback("فتح صفحة الدخول الآمنة لدى Auth0…", "active");
    try {
      await auth.login();
      await refreshAuthStatus();
      window.dispatchEvent(new Event("aicouncil-auth-ready"));
    } catch (error) {
      const code = error && typeof error.code === "string" ? error.code : "AUTH0_LOGIN_FAILED";
      setAuthFeedback(
        councilErrorMessages[code] || "مصادقة Auth0 غير متاحة حاليًا.",
        "error"
      );
      await refreshAuthStatus();
    }
  });
}

if (authLogoutButton) {
  authLogoutButton.addEventListener("click", async () => {
    const auth = window.AICouncilAuth;
    if (!auth || !auth.isConfigured()) return;
    authLogoutButton.disabled = true;
    try {
      await auth.logout();
      setAuthFeedback("تم مسح بيانات الاعتماد المحلية المشفرة. قد تبقى جلسة المتصفح لدى Auth0 قائمة.", "muted");
    } catch {
      setAuthFeedback("تعذر مسح بيانات الاعتماد المحلية.", "error");
    }
    await refreshAuthStatus();
    window.dispatchEvent(new Event("aicouncil-auth-ready"));
  });
}

window.addEventListener("aicouncil-auth-ready", () => {
  refreshAuthStatus();
  updateCouncilAvailability();
});
window.addEventListener("aicouncil-auth-state-changed", refreshAuthStatus);

if (startCouncilButton) {
  startCouncilButton.addEventListener("click", async () => {
    if (councilRunning || !window.AICouncilStream) return;
    const prompt = councilPrompt ? councilPrompt.value.trim() : "";
    if (!publicConfirmation || !publicConfirmation.checked) {
      setCouncilFeedback(councilErrorMessages.PUBLIC_CONFIRMATION_REQUIRED, "error");
      return;
    }

    resetCouncilStages();
    if (councilOutput) councilOutput.hidden = true;
    setCouncilRunning(true);
    if (councilStatus) councilStatus.textContent = "جارٍ الاتصال الآمن";
    if (councilConnectionChip) councilConnectionChip.textContent = "جارٍ التحقق";
    setCouncilFeedback("نطلب رمز الدخول، ثم نفتح تدفق المراحل الحقيقي.", "active");
    councilAbortController = new AbortController();

    try {
      await window.AICouncilStream.run({
        prompt,
        confirmedPublic: true,
        signal: councilAbortController.signal,
        onEvent: handleCouncilEvent
      });
    } catch (error) {
      const code = error && typeof error.code === "string" ? error.code : "COUNCIL_STREAM_FAILED";
      stopCouncilMetrics(code === "CANCELLED" ? "أوقف المستخدم الجلسة" : "انقطع التدفق بأمان");
      if (councilSessionStarted) {
        for (const [stageId, node] of councilStageNodes) {
          if (node.dataset.status === "active") {
            setCouncilStageStatus(stageId, "failed", "انقطع التدفق · بلا إعادة محاولة");
            setOrbStageStatus(stageId, "failed");
          }
        }
        setOrbCouncilState("HALTED", "توقف التدفق بأمان");
        councilSessionStarted = false;
      }
      if (code === "COUNCIL_STREAM_INCOMPLETE" && councilStatus) {
        councilStatus.textContent = "انتهى التدفق دون اكتمال";
      } else if (councilStatus && code !== "CANCELLED") {
        councilStatus.textContent = "فشل الاتصال";
      }
      if (code === "AUTH0_LOGIN_REQUIRED" || code === "AUTH0_TOKEN_UNAVAILABLE" || code === "AUTH_REQUIRED") {
        if (window.AICouncilAuth) {
          // The token is no longer safe for a complete multi-stage session.
          await refreshAuthStatus();
        }
      }
      if (councilFeedback && councilFeedback.dataset.kind !== "error") {
        setCouncilFeedback(councilErrorMessages[code] || ("لم تكتمل الجلسة: " + code), "error");
      }
    } finally {
      stopCouncilMetrics();
      setCouncilRunning(false);
    }
  });
}

if (cancelCouncilButton) {
  cancelCouncilButton.addEventListener("click", () => {
    if (councilAbortController) councilAbortController.abort();
    setCouncilFeedback("تم طلب إيقاف العرض. لن نعيد إرسال أي مرحلة. الطلب الجاري قد يكون وصل إلى المزوّد ولا يمكن سحبه.", "muted");
  });
}

updateCouncilAvailability();
refreshAuthStatus();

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
