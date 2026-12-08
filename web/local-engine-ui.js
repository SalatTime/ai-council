import {
  LocalModelClient,
  normalizeLocalEndpoint,
  runCouncilStages,
} from "./local-engine.js";

const CONFIG_KEY = "ai-council-local-engine-v1";
const DEFAULT_ENDPOINT = "http://localhost:11434";
const STAGES = [
  { id: "analysis", label: "التحليل المستقل", short: "تحليل" },
  { id: "critique", label: "النقد وكشف الثغرات", short: "نقد" },
  { id: "alternatives", label: "البدائل والاحتمالات", short: "بدائل" },
  { id: "synthesis", label: "تركيب الخلاصة", short: "خلاصة" },
];

function readConfig() {
  try {
    const value = JSON.parse(window.localStorage.getItem(CONFIG_KEY) || "null");
    return {
      endpoint: typeof value?.endpoint === "string" ? value.endpoint : DEFAULT_ENDPOINT,
      model: typeof value?.model === "string" ? value.model : "",
      models: value?.models && typeof value.models === "object" ? value.models : {},
    };
  } catch {
    return { endpoint: DEFAULT_ENDPOINT, model: "" };
  }
}

function saveConfig(endpoint, models) {
  try {
    window.localStorage.setItem(CONFIG_KEY, JSON.stringify({ endpoint, models }));
  } catch {
    // A connection still works for this page even when local storage is unavailable.
  }
}

function addStylesheet() {
  if (document.querySelector('link[data-local-engine-styles]')) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "./local-engine.css";
  link.dataset.localEngineStyles = "true";
  document.head.append(link);
}

function createPanel() {
  const panel = document.createElement("section");
  panel.className = "local-engine-card";
  panel.id = "local-engine-card";
  panel.setAttribute("aria-labelledby", "local-engine-title");
  panel.innerHTML = `
    <header class="local-engine-header">
      <div class="local-engine-heading">
        <span class="local-engine-mark" aria-hidden="true">◈</span>
        <div>
          <p class="local-engine-eyebrow">PRIVATE RUNTIME / ON-DEVICE</p>
          <h2 id="local-engine-title">المحرك المحلي</h2>
          <p>المداولات تعمل على جهازك أو شبكتك الخاصة؛ لا نرسل السؤال إلى خادم AI Council.</p>
        </div>
      </div>
      <div class="local-engine-actions">
        <span class="local-engine-status" id="local-engine-status" data-state="offline">غير متصل</span>
        <button class="local-engine-toggle" id="local-engine-toggle" type="button" aria-expanded="false" aria-controls="local-engine-settings">إعداد الاتصال</button>
      </div>
    </header>
    <div class="local-engine-settings" id="local-engine-settings" hidden>
      <label for="local-engine-endpoint">عنوان المحرك المحلي</label>
      <div class="local-engine-connect-row">
        <input id="local-engine-endpoint" type="url" inputmode="url" autocomplete="url" spellcheck="false" value="http://localhost:11434" placeholder="http://localhost:11434">
        <button class="local-engine-connect" id="local-engine-connect" type="button">اختبر الاتصال</button>
      </div>
      <fieldset class="local-stage-model-grid" id="local-stage-model-grid" disabled>
        <legend>توزيع النماذج على أدوار المجلس</legend>
        \${STAGES.map((stage) => \`
          <label class="local-stage-model-field" for="local-engine-model-\${stage.id}">
            <span>\${stage.label}</span>
            <select id="local-engine-model-\${stage.id}" data-stage-model="\${stage.id}" disabled>
              <option value="">اختبر الاتصال أولًا</option>
            </select>
          </label>\`).join("")}
      </fieldset>
      <p class="local-engine-note" id="local-engine-note" role="status" aria-live="polite">
        لا يحدث أي اتصال تلقائي. اضغط «اختبر الاتصال» لجلب قائمة النماذج المحلية فقط.
      </p>
      <p class="local-engine-privacy">يسمح التطبيق فقط بعناوين localhost أو IP خاصة أو نطاقات .local. لا مفاتيح API ولا تحويل إلى خدمة سحابية.</p>
    </div>
    <div class="local-engine-runway" id="local-engine-runway" aria-label="مراحل المجلس" hidden>
      ${STAGES.map((stage, index) => `
        <div class="local-stage" data-local-stage="${stage.id}" data-state="pending">
          <span class="local-stage-index">0${index + 1}</span>
          <span class="local-stage-name">${stage.short}</span>
          <span class="local-stage-state" aria-hidden="true">—</span>
        </div>`).join("")}
    </div>
    <div class="local-engine-run-note" id="local-engine-run-note" role="status" aria-live="polite">
      اختر محركًا محليًا لبدء جلسة حقيقية. المراحل الأربع تستخدم النموذج نفسه بالتتابع، ولا تمثل إجماع مزوّدين مستقلين.
    </div>
  `;

  const reportCanvas = document.getElementById("report-canvas");
  if (reportCanvas?.parentNode) {
    reportCanvas.parentNode.insertBefore(panel, reportCanvas);
  } else {
    document.querySelector(".command-main")?.append(panel);
  }

  const controls = document.querySelector(".command-controls-right");
  if (controls && !document.getElementById("local-engine-stop")) {
    const stop = document.createElement("button");
    stop.className = "local-engine-stop";
    stop.id = "local-engine-stop";
    stop.type = "button";
    stop.textContent = "إيقاف";
    stop.hidden = true;
    controls.append(stop);
  }

  return panel;
}

function humanizeError(error) {
  const code = String(error?.message || error);
  const messages = {
    LOCAL_ENDPOINT_REQUIRED: "العنوان ليس محليًا أو خاصًا. استخدم localhost أو عنوان شبكة خاصة مثل 192.168.x.x.",
    LOCAL_ENDPOINT_INVALID: "صيغة العنوان غير صالحة. أدخل أصلًا محليًا فقط دون مسار أو بيانات دخول.",
    LOCAL_ENGINE_UNREACHABLE: "تعذّر الوصول إلى المحرك. تحقق من تشغيله، وسماح المتصفح للشبكة المحلية، وإعداد CORS للأصل الحالي.",
    LOCAL_ENGINE_INVALID_RESPONSE: "استجابة المحرك ليست JSON صالحًا.",
    LOCAL_ENGINE_INVALID_MODEL_LIST: "لم يُرجع المحرك قائمة نماذج متوافقة.",
    LOCAL_ENGINE_NO_MODELS: "اتصل الخادم المحلي لكنه لا يعرض أي نموذج جاهز.",
    LOCAL_ENGINE_EMPTY_RESPONSE: "اكتمل الطلب دون نص إجابة. لم يتم تشغيل مرحلة بديلة.",
    LOCAL_ENGINE_CLOUD_MODEL_BLOCKED: "تم منع هذا النموذج لأنه نموذج Cloud وليس نموذجًا محليًا خالصًا. نزّل نسخة محلية وأوقف Ollama Cloud أولًا.",
    LOCAL_ENGINE_SECURE_CONTEXT_REQUIRED: "يلزم فتح AI Council عبر HTTPS أو localhost قبل الاتصال بعنوان محلي.",
    LOCAL_ENGINE_PERMISSION_DENIED_LOCAL_NETWORK: "رفض المتصفح إذن الشبكة المحلية. افتح إعدادات الموقع في المتصفح واسمح بـ Local Network، ثم أعد المحاولة.",
    LOCAL_ENGINE_PERMISSION_DENIED_LOOPBACK_NETWORK: "رفض المتصفح إذن loopback. افتح إعدادات الموقع في المتصفح واسمح بـ Loopback Network، ثم أعد المحاولة.",
    LOCAL_ENGINE_MODEL_REQUIRED: "اختر نموذجًا محليًا أولًا.",
    LOCAL_ENGINE_MESSAGES_INVALID: "بنية رسائل النموذج غير صالحة.",
    PROMPT_REQUIRED: "اكتب السؤال أولًا.",
    PROMPT_TOO_LARGE: "السؤال أطول من الحد المحلي البالغ 8,000 حرف.",
  };
  if (messages[code]) return messages[code];
  if (code.startsWith("LOCAL_ENGINE_HTTP_")) {
    return "رفض المحرك المحلي الطلب برمز HTTP " + code.replace("LOCAL_ENGINE_HTTP_", "") + ".";
  }
  return "تعذّر إكمال المداولة المحلية. توقفت المراحل دون إعادة إرسال أو تحويل إلى مزوّد آخر.";
}

function setStageState(id, state) {
  const item = document.querySelector('[data-local-stage="' + id + '"]');
  if (!item) return;
  item.dataset.state = state;
  const stateNode = item.querySelector(".local-stage-state");
  if (stateNode) stateNode.textContent = state === "running" ? "…" : state === "completed" ? "✓" : state === "failed" ? "!" : "—";
}

function updateReportPanel(name, text) {
  const panel = document.querySelector('[data-report-panel="' + name + '"]');
  if (!panel) return;
  const paragraph = panel.querySelector("p");
  if (paragraph) paragraph.textContent = text;
  panel.querySelector(".report-placeholder")?.remove();
}

function renderStageDetails(results) {
  const panel = document.querySelector('[data-report-panel="method"]');
  if (!panel) return;
  panel.querySelector("#local-report-stage-details")?.remove();

  const details = document.createElement("div");
  details.className = "local-report-stage-details";
  details.id = "local-report-stage-details";

  results.forEach((result, index) => {
    const article = document.createElement("article");
    article.className = "local-report-stage-result";
    const heading = document.createElement("h4");
    heading.textContent = "0" + (index + 1) + " / " + result.label + " · " + result.model;
    const output = document.createElement("p");
    output.textContent = result.answer;
    article.append(heading, output);
    details.append(article);
  });
  panel.append(details);
}

function renderResults({ prompt, models, mode, results, attachmentCount }) {
  const synthesis = results.find((stage) => stage.id === "synthesis")?.answer || "";
  const critique = results.find((stage) => stage.id === "critique")?.answer || "";
  const alternatives = results.find((stage) => stage.id === "alternatives")?.answer || "";
  const assignments = STAGES.map((stage) => stage.label + ": " + models[stage.id]).join(" · ");
  const uniqueModelCount = new Set(Object.values(models)).size;

  updateReportPanel("summary", synthesis);
  updateReportPanel("method", "أُجريت أربع استدعاءات محلية متتابعة باستخدام " + uniqueModelCount + " نموذج مختلف. توزيع الأدوار: " + assignments + ". لم تُرسل أي مطالبة إلى مزوّد سحابي.");
  updateReportPanel("evidence", "لم يُجرَ بحث ويب أو تحقق خارجي من المصادر. النتائج مولّدة من النماذج المحلية المختارة فقط، وليست إثباتًا للحقائق أو بديلًا عن المصادر.");
  updateReportPanel("differences", "النقد:\n" + critique + "\n\nالبدائل:\n" + alternatives);
  updateReportPanel("conclusion", synthesis);
  renderStageDetails(results);

  const reportStatus = document.getElementById("report-status");
  if (reportStatus) {
    reportStatus.textContent = "اكتملت المراحل الأربع باستخدام " + uniqueModelCount + " نموذج محلي. لا يوجد بحث ويب أو مزوّد سحابي في هذه الجلسة." +
      (attachmentCount ? " لم تُقرأ الملفات المختارة؛ استُخدم نص السؤال فقط." : "");
  }
  const reportQuery = document.getElementById("report-query");
  if (reportQuery) {
    reportQuery.textContent = "السؤال: " + prompt + " · النماذج المحلية: " + assignments + " · النمط: " + (mode === "deepthink" ? "DeepThink" : "Normal");
    reportQuery.hidden = false;
  }

  const reportState = document.querySelector(".report-state");
  if (reportState) reportState.textContent = "اكتملت المداولة · محلي";
  const footer = document.querySelector(".report-footer span:last-child");
  if (footer) footer.textContent = "LOCAL ENGINE / " + uniqueModelCount + " MODEL(S)";

  const summaryTab = document.querySelector('[data-report-tab="summary"]');
  summaryTab?.click();
  document.getElementById("report-canvas")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function setupPwa() {
  if (!document.querySelector('link[rel="manifest"]')) {
    const manifest = document.createElement("link");
    manifest.rel = "manifest";
    manifest.href = "./manifest.webmanifest";
    document.head.append(manifest);
  }
  if (!document.querySelector('link[rel="icon"][data-ai-council-icon]')) {
    const icon = document.createElement("link");
    icon.rel = "icon";
    icon.type = "image/svg+xml";
    icon.href = "./icon.svg";
    icon.dataset.aiCouncilIcon = "true";
    document.head.append(icon);
  }
  const isSecureOrigin = window.location.protocol === "https:" ||
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1";
  if ("serviceWorker" in navigator && isSecureOrigin) {
    navigator.serviceWorker.register("./service-worker.js", { scope: "./" }).catch(() => {
      // The application remains usable without offline installation.
    });
  }
}

async function queryLocalNetworkPermission(permissionName) {
  if (!navigator.permissions?.query) return "prompt";
  try {
    const permission = await navigator.permissions.query({ name: permissionName });
    return permission.state;
  } catch {
    // Older browsers may not recognize granular Local Network Access permission names.
    return "prompt";
  }
}

function initialize() {
  if (!document.getElementById("command-form") || document.getElementById("local-engine-card")) return;

  setupPwa();
  addStylesheet();
  createPanel();
  const config = readConfig();
  const endpointInput = document.getElementById("local-engine-endpoint");
  const stageModelSelects = STAGES.map((stage) => document.getElementById("local-engine-model-" + stage.id));
  const stageModelGrid = document.getElementById("local-stage-model-grid");
  const connectButton = document.getElementById("local-engine-connect");
  const toggleButton = document.getElementById("local-engine-toggle");
  const settingsPanel = document.getElementById("local-engine-settings");
  const status = document.getElementById("local-engine-status");
  const note = document.getElementById("local-engine-note");
  const runNote = document.getElementById("local-engine-run-note");
  const runway = document.getElementById("local-engine-runway");
  const stopButton = document.getElementById("local-engine-stop");
  const sendButton = document.querySelector(".command-send");

  endpointInput.value = config.endpoint;

  let client = null;
  let models = [];
  let abortController = null;

  function selectedModels() {
    return Object.fromEntries(STAGES.map((stage, index) => [stage.id, stageModelSelects[index]?.value || ""]));
  }

  function isConnected() {
    const selected = selectedModels();
    return Boolean(client && models.length > 0 &&
      STAGES.every((stage) => models.some((model) => model.id === selected[stage.id])));
  }

  function persistModelAssignments() {
    config.models = selectedModels();
    saveConfig(client.endpoint, config.models);
  }

  function setConnectionState(state, message) {
    status.dataset.state = state;
    status.textContent = state === "connected" ? "متصل محليًا" : state === "checking" ? "جارٍ الاختبار" : state === "error" ? "تعذّر الاتصال" : "غير متصل";
    note.textContent = message;
  }

  toggleButton.addEventListener("click", () => {
    settingsPanel.hidden = !settingsPanel.hidden;
    toggleButton.setAttribute("aria-expanded", String(!settingsPanel.hidden));
  });

  connectButton.addEventListener("click", async () => {
    connectButton.disabled = true;
    setConnectionState("checking", "يُطلب الآن عنوان /v1/models من المحرك المحلي فقط؛ لم يُرسل السؤال.");
    try {
      if (!window.isSecureContext) throw new Error("LOCAL_ENGINE_SECURE_CONTEXT_REQUIRED");
      const normalized = normalizeLocalEndpoint(endpointInput.value);
      const permissionName = normalized.addressSpace === "loopback" ? "loopback-network" : "local-network";
      const permissionState = await queryLocalNetworkPermission(permissionName);
      if (permissionState === "denied") {
        throw new Error("LOCAL_ENGINE_PERMISSION_DENIED_" + permissionName.toUpperCase());
      }
      const candidate = new LocalModelClient({ endpoint: normalized.endpoint });
      const availableModels = await candidate.listModels();
      client = candidate;
      models = availableModels;
      const fallbackModel = availableModels.some((model) => model.id === config.model) ? config.model : availableModels[0].id;
      stageModelSelects.forEach((select, index) => {
        const stage = STAGES[index];
        select.replaceChildren();
        availableModels.forEach((model) => {
          const option = document.createElement("option");
          option.value = model.id;
          option.textContent = model.id;
          select.append(option);
        });
        const preferred = availableModels.some((model) => model.id === config.models?.[stage.id])
          ? config.models[stage.id]
          : fallbackModel;
        select.value = preferred;
        select.disabled = false;
      });
      stageModelGrid.disabled = false;
      config.endpoint = normalized.endpoint;
      persistModelAssignments();
      setConnectionState("connected", "تم العثور على " + availableModels.length + " نموذج محلي. اختر نموذجًا لكل دور قبل بدء الاستدلال.");
      const unique = new Set(Object.values(selectedModels())).size;
      runNote.textContent = "المحرك جاهز. يمكنك استخدام " + unique + " نموذج محلي مختلف في المراحل الأربع، بالتتابع.";
    } catch (error) {
      client = null;
      models = [];
      stageModelSelects.forEach((select) => {
        select.replaceChildren(new Option("اختبر الاتصال أولًا", ""));
        select.disabled = true;
      });
      stageModelGrid.disabled = true;
      setConnectionState("error", humanizeError(error));
      runNote.textContent = "لم يبدأ أي استدلال. أصلح الاتصال المحلي ثم أعد الاختبار.";
    } finally {
      connectButton.disabled = false;
    }
  });

  endpointInput.addEventListener("input", () => {
    if (client && endpointInput.value.trim().replace(/\/$/, "") !== client.endpoint) {
      abortController?.abort();
      client = null;
      models = [];
      stageModelSelects.forEach((select) => {
        select.replaceChildren(new Option("اختبر الاتصال أولًا", ""));
        select.disabled = true;
      });
      stageModelGrid.disabled = true;
      setConnectionState("offline", "تغيّر عنوان المحرك؛ اختبر الاتصال مجددًا قبل إرسال أي سؤال.");
      runNote.textContent = "تم فصل الاتصال السابق لمنع إرسال السؤال إلى عنوان قديم.";
    }
  });

  stageModelSelects.forEach((select) => {
    select.addEventListener("change", () => {
      if (client && models.some((model) => model.id === select.value)) persistModelAssignments();
    });
  });

  stopButton.addEventListener("click", () => {
    abortController?.abort();
  });

  window.aiCouncilLocalEngine = {
    isConnected,
    async run({ prompt, mode = "normal", attachmentCount = 0 } = {}) {
      if (!isConnected()) {
        runNote.textContent = "اربط المحرك المحلي واختبر الاتصال قبل بدء المداولة.";
        settingsPanel.hidden = false;
        toggleButton.setAttribute("aria-expanded", "true");
        endpointInput.focus();
        return;
      }

      abortController = new AbortController();
      runway.hidden = false;
      stopButton.hidden = false;
      if (sendButton) sendButton.disabled = true;
      runNote.textContent = "بدأت المداولة المحلية. يُستخدم النموذج نفسه بالتتابع في المراحل الأربع.";
      STAGES.forEach((stage) => setStageState(stage.id, "pending"));

      try {
        const results = await runCouncilStages({
          client,
          models: selectedModels(),
          prompt,
          mode,
          signal: abortController.signal,
          onStage: (event) => {
            setStageState(event.id, event.status);
            if (event.status === "running") {
              runNote.textContent = "المرحلة " + (event.index + 1) + " من 4: " + event.label;
            }
          },
        });
        renderResults({ prompt, models: selectedModels(), mode, results, attachmentCount });
        runNote.textContent = "اكتملت المراحل الأربع بنجاح على المحرك المحلي.";
      } catch (error) {
        const aborted = error?.name === "AbortError" || abortController.signal.aborted;
        if (!aborted) {
          const active = document.querySelector('.local-stage[data-state="running"]');
          if (active) setStageState(active.dataset.localStage, "failed");
        }
        const message = aborted ? "أوقفت المداولة بناءً على طلبك. لم تُرسل أي مرحلة أخرى." : humanizeError(error);
        runNote.textContent = message;
        const reportStatus = document.getElementById("report-status");
        if (reportStatus) reportStatus.textContent = message;
      } finally {
        abortController = null;
        stopButton.hidden = true;
        if (sendButton) sendButton.disabled = false;
      }
    },
  };

  document.dispatchEvent(new CustomEvent("ai-council-local-engine-ready"));
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initialize, { once: true });
} else {
  initialize();
}
