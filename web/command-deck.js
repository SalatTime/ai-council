(() => {
  "use strict";

  const form = document.getElementById("command-form");
  const promptInput = document.getElementById("command-input");
  const sendButton = document.getElementById("command-send");
  const cancelButton = document.getElementById("command-cancel");
  const publicConfirm = document.getElementById("command-public-confirm");
  const fileInput = document.getElementById("command-files");
  const attachButton = document.getElementById("command-attach-button");
  const attachmentTray = document.getElementById("command-attachments");
  const reportStatus = document.getElementById("report-status");
  const reportState = document.getElementById("report-state-label");
  const reportStateBadge = reportState?.closest(".report-state");
  const reportQuery = document.getElementById("report-query");
  const reportSummary = document.getElementById("report-summary-content");
  const reportMethod = document.getElementById("report-method-list");
  const reportEvidence = document.getElementById("report-evidence-list");
  const reportDifferences = document.getElementById("report-differences-content");
  const reportConclusion = document.getElementById("report-conclusion-content");
  const reportTabs = Array.from(document.querySelectorAll("[data-report-tab]"));
  const reportPanels = Array.from(document.querySelectorAll("[data-report-panel]"));
  const storageKey = "ai-council-command-draft-v2";
  const STAGE_LABELS = {
    analysis: "التحليل المستقل",
    critique: "النقد وكشف الثغرات",
    alternative: "البدائل والاحتمالات",
    answer: "تركيب الإجابة النهائية"
  };

  let activeController = null;
  let running = false;
  let searchSources = [];
  let completedStages = [];

  function setStatus(message, state = "idle") {
    if (reportStatus) {
      reportStatus.textContent = message;
      reportStatus.dataset.state = state;
    }
    if (reportState) {
      reportState.textContent = state === "running" ? "جلسة جارية" :
        state === "complete" ? "اكتملت الجلسة" :
        state === "error" ? "توقفت الجلسة" : "بانتظار الاتصال";
    }
    if (reportStateBadge) reportStateBadge.dataset.state = state;
  }

  function createTextElement(tag, className, value) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.textContent = String(value ?? "");
    return element;
  }

  function resetReport() {
    searchSources = [];
    completedStages = [];
    if (reportQuery) reportQuery.hidden = true;
    if (reportSummary) reportSummary.textContent = "بانتظار حدث التحليل من الخادم.";
    if (reportMethod) {
      reportMethod.replaceChildren(createTextElement("li", "", "لم تصل أحداث بحث بعد."));
    }
    if (reportEvidence) reportEvidence.textContent = "لا توجد مصادر مستلمة.";
    if (reportDifferences) reportDifferences.textContent = "تُعرض مخرجات النقد والبدائل بعد وصولها.";
    if (reportConclusion) reportConclusion.textContent = "بانتظار اكتمال المراحل الأربع.";
  }

  function appendMethod(message) {
    if (!reportMethod) return;
    const item = createTextElement("li", "", message);
    if (reportMethod.children.length === 1 &&
        reportMethod.textContent === "لم تصل أحداث بحث بعد.") {
      reportMethod.replaceChildren(item);
    } else {
      reportMethod.append(item);
    }
  }

  function stageCard(stage, answer) {
    const card = createTextElement("article", "report-live-stage", "");
    card.append(
      createTextElement("strong", "", STAGE_LABELS[stage] || stage),
      createTextElement("p", "", answer)
    );
    return card;
  }

  function renderEvidence(results) {
    if (!reportEvidence) return;
    reportEvidence.replaceChildren();
    if (!Array.isArray(results) || results.length === 0) {
      reportEvidence.textContent = "اكتمل البحث دون مصادر صالحة للعرض.";
      return;
    }
    results.forEach((item) => {
      let url;
      try { url = new URL(item.url); } catch { return; }
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
      const card = createTextElement("article", "report-source", "");
      const link = document.createElement("a");
      link.href = url.toString();
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = item.title;
      card.append(link, createTextElement("p", "", item.snippet));
      if (item.publishedAt) {
        const time = document.createElement("time");
        time.dateTime = item.publishedAt;
        time.textContent = "تاريخ النشر: " + item.publishedAt;
        card.append(time);
      }
      reportEvidence.append(card);
    });
    if (!reportEvidence.children.length) {
      reportEvidence.textContent = "لم تصل روابط صالحة وآمنة للعرض.";
    }
  }

  function errorMessage(error) {
    const code = typeof error?.code === "string" ? error.code : "COUNCIL_UNKNOWN_ERROR";
    const known = {
      COUNCIL_API_DISABLED: "لم يُضبط عنوان Worker في إعدادات البناء. بقي الطلب مسودة محلية ولم يبدأ الاتصال.",
      COUNCIL_API_CONFIGURATION_INVALID: "عنوان Worker غير صالح. لم يُرسل الطلب.",
      AUTH_NOT_CONFIGURED: "مصادقة Auth0 غير مهيأة في هذا التطبيق. لم يُرسل الطلب إلى الخادم.",
      AUTH0_NOT_CONFIGURED: "مصادقة Auth0 غير مفعلة بعد. لم يُرسل الطلب.",
      AUTH0_TOKEN_UNAVAILABLE: "لم يتوفر رمز دخول صالح. سجّل الدخول بعد إعداد Auth0.",
      AUTH_TOKEN_UNAVAILABLE: "لم يتوفر رمز دخول صالح. لم يبدأ طلب الخادم.",
      AUTH_REQUIRED: "رفض الخادم الطلب لعدم وجود جلسة دخول صالحة.",
      ACCESS_DENIED: "حساب الدخول غير مخوّل لاستخدام المجلس.",
      COUNCIL_NOT_READY: "الخادم غير جاهز؛ إعداد D1 أو OIDC أو المخطط غير مكتمل.",
      SERVER_NOT_CONFIGURED_FAIL_CLOSED: "الخادم مغلق احترازيًا: إعداد D1 أو OIDC غير مكتمل.",
      OIDC_CONFIGURATION_INVALID_FAIL_CLOSED: "إعداد OIDC في الخادم غير صالح.",
      WEB_SEARCH_NOT_CONFIGURED: "محرك البحث غير مهيأ على الخادم أو ما زال معطّلًا.",
      WEB_SEARCH_QUOTA_UNVERIFIED: "حصة البحث المجانية لم تُتحقق حديثًا أو لم تُسجل بعد في دفتر D1؛ لم يُرسل طلب بحث.",
      WEB_SEARCH_LEDGER_FAILED: "تعذر حجز رصيد البحث أو تسجيل علامة الإرسال بأمان؛ لم نرسل طلب البحث إلى المحرك.",
      WEB_SEARCH_INVALID_QUERY: "عبارة البحث تتجاوز الحد المسموح به؛ لم يتم إرسالها.",
      WEB_SEARCH_PROVIDER_REJECTED: "رفض محرك البحث الطلب. حُجز الرصيد احترازيًا ولن تتم إعادة المحاولة.",
      WEB_SEARCH_OUTCOME_UNKNOWN: "نتيجة طلب البحث غير مؤكدة. تم إيقاف الجلسة دون إعادة إرسال أو تحويل إلى مزود آخر.",
      COUNCIL_NETWORK_UNAVAILABLE: "تعذر تأكيد وصول رد من الخادم. قد يكون الطلب وصل؛ اعتبر حالته غير مؤكدة ولا تعِد إرساله تلقائيًا.",
      COUNCIL_STREAM_IDLE_TIMEOUT: "انقطع تدفق الأحداث أثناء الانتظار. حالة الطلب قد تكون غير مؤكدة؛ لن نعيد إرساله.",
      COUNCIL_STREAM_INTERRUPTED: "انقطع تدفق الخادم. لا يمكن الجزم هل اكتملت عملية حالية؛ لن نعيد الإرسال.",
      COUNCIL_STREAM_INCOMPLETE: "أغلق الخادم التدفق قبل إرسال حدث الاكتمال. أوقفنا الجلسة دون إعادة محاولة.",
      CANCELLED: "أوقفت قراءة التدفق من هذا الجهاز. قد يبقى استدعاء بدأ بالفعل محسوبًا في الخادم؛ لن تتم إعادة محاولته.",
      INVALID_PROMPT: "السؤال فارغ أو أطول من الحد المسموح.",
      PUBLIC_CONFIRMATION_REQUIRED: "يلزم تأكيد أن السؤال عام قبل إرساله.",
      COUNCIL_STAGE_FAILED: "فشلت إحدى مراحل المجلس. لن تبدأ المرحلة التالية."
    };
    return known[code] || ("توقفت الجلسة برمز: " + code + ". لم تتم أي إعادة محاولة تلقائية.");
  }

  function saveDraft(value) {
    try {
      window.localStorage.setItem(storageKey, value);
      return true;
    } catch {
      return false;
    }
  }

  function setRunning(value) {
    running = value;
    if (sendButton) sendButton.disabled = value;
    if (promptInput) promptInput.disabled = value;
    if (publicConfirm) publicConfirm.disabled = value;
    if (cancelButton) cancelButton.hidden = !value;
    if (sendButton) sendButton.setAttribute("aria-busy", String(value));
  }

  function handleEvent(name, data) {
    if (name === "session") {
      setStatus("وصل تأكيد بدء الجلسة من الخادم. ننتظر حدث البحث قبل أي مرحلة نموذج.", "running");
      appendMethod("أكد الخادم بدء جلسة بحث ومداولة ذات أربع مراحل.");
      return;
    }
    if (name === "search") {
      if (data.status === "started") {
        appendMethod("أرسل الخادم إشارة بدء البحث عبر Tavily.");
        setStatus("بدأ البحث وفق حدث SSE موثّق من الخادم.", "running");
      } else if (data.status === "completed") {
        searchSources = Array.isArray(data.results) ? data.results : [];
        renderEvidence(searchSources);
        appendMethod("اكتمل البحث؛ أعاد الخادم " + searchSources.length + " مصدرًا صالحًا. رصيد البحث المستهلك: " + data.creditsConsumed + ".");
        setStatus("اكتمل البحث ووصلت مصادره. بدأت المداولة بعد ذلك.", "running");
      }
      return;
    }
    if (name === "stage") {
      const label = STAGE_LABELS[data.id] || data.label || data.id;
      if (data.status === "started") {
        appendMethod("بدأت مرحلة: " + label + " — بحسب حدث الخادم.");
        setStatus("مرحلة الخادم الجارية: " + label, "running");
      } else if (data.status === "completed") {
        completedStages.push({ id: data.id, answer: data.answer });
        appendMethod("اكتملت مرحلة: " + label + ".");
        if (data.id === "analysis" && reportSummary) {
          reportSummary.replaceChildren(stageCard("analysis", data.answer));
        }
        if ((data.id === "critique" || data.id === "alternative") && reportDifferences) {
          if (completedStages.filter((item) => item.id === "critique" || item.id === "alternative").length === 1) {
            reportDifferences.replaceChildren();
          }
          reportDifferences.append(stageCard(data.id, data.answer));
        }
        if (data.id === "answer" && reportConclusion) {
          reportConclusion.replaceChildren(stageCard("answer", data.answer));
        }
        setStatus("اكتملت مرحلة " + label + " وفق تأكيد الخادم.", "running");
      }
      return;
    }
    if (name === "done") {
      if (reportConclusion) {
        reportConclusion.replaceChildren(stageCard("answer", data.answer));
      }
      appendMethod("أرسل الخادم حدث الاكتمال النهائي بعد المراحل الأربع.");
      setStatus("اكتملت جلسة البحث والمداولة. النتائج أدناه مستلمة من الخادم.", "complete");
    }
  }

  if (attachButton && fileInput && attachmentTray) {
    attachButton.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
      const files = Array.from(fileInput.files || []);
      attachmentTray.replaceChildren();
      if (!files.length) {
        attachmentTray.hidden = true;
        return;
      }
      attachmentTray.append(createTextElement(
        "div",
        "",
        "اختيار محلي فقط — لا يتم رفع الملفات أو إرسال محتواها إلى الخادم."
      ));
      const list = createTextElement("div", "command-file-list", "");
      files.slice(0, 8).forEach((file) => {
        list.append(createTextElement("span", "command-file-chip", file.name));
      });
      if (files.length > 8) {
        list.append(createTextElement("span", "command-file-chip", "+" + (files.length - 8)));
      }
      attachmentTray.append(list);
      attachmentTray.hidden = false;
    });
  }

  reportTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.reportTab;
      reportTabs.forEach((item) => {
        const active = item === tab;
        item.classList.toggle("is-active", active);
        item.setAttribute("aria-selected", String(active));
      });
      reportPanels.forEach((panel) => {
        panel.hidden = panel.dataset.reportPanel !== target;
      });
    });
  });

  if (form && promptInput) {
    promptInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        form.requestSubmit();
      }
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (running) return;
      const prompt = promptInput.value.trim();
      if (!prompt) {
        setStatus("اكتب سؤالك أولًا. لم يتم إرسال شيء.", "error");
        promptInput.focus();
        return;
      }
      if (!publicConfirm?.checked) {
        setStatus("ضع علامة التأكيد أولًا: سيُرسل السؤال العام إلى الخادم ومحرك البحث والمجلس.", "error");
        publicConfirm?.focus();
        return;
      }

      resetReport();
      const stored = saveDraft(prompt);
      if (reportQuery) {
        reportQuery.textContent = "السؤال: " + prompt + " · النمط: Normal · التصنيف: PUBLIC";
        reportQuery.hidden = false;
      }
      setRunning(true);
      setStatus(
        stored
          ? "تم حفظ نسخة مسودة محلية. جارٍ طلب الاتصال الآمن؛ لم تصل إشارة بدء من الخادم بعد."
          : "تعذر حفظ المسودة محليًا. جارٍ طلب الاتصال الآمن؛ لم تصل إشارة بدء من الخادم بعد.",
        "running"
      );
      const stream = window.AICouncilStream;
      if (!stream || typeof stream.runResearch !== "function") {
        setRunning(false);
        setStatus("عميل تدفق الخادم غير موجود في هذه النسخة. " + (stored ? "بقي السؤال مسودة محلية." : "لم يتم حفظ المسودة."), "error");
        return;
      }

      activeController = new AbortController();
      try {
        const result = await stream.runResearch({
          prompt,
          confirmedPublic: true,
          signal: activeController.signal,
          onEvent: handleEvent
        });
        if (!result || typeof result.answer !== "string") {
          throw Object.assign(new Error("COUNCIL_STREAM_INCOMPLETE"), { code: "COUNCIL_STREAM_INCOMPLETE" });
        }
        if (reportConclusion) reportConclusion.replaceChildren(stageCard("answer", result.answer));
        setStatus("اكتملت الجلسة بنجاح بعد تأكيد SSE من الخادم.", "complete");
        try { window.localStorage.removeItem(storageKey); } catch { /* Keep result visible. */ }
      } catch (error) {
        setStatus(errorMessage(error) + (stored ? " حُفظ نص السؤال كمسودة محلية." : ""), "error");
      } finally {
        activeController = null;
        setRunning(false);
      }
    });
  }

  if (cancelButton) {
    cancelButton.addEventListener("click", () => {
      if (!activeController || !running) return;
      setStatus("طُلب إيقاف التدفق من هذا الجهاز. إذا كان الخادم قد أرسل طلبًا بالفعل، فقد يظل استهلاكه محسوبًا أو تصبح نتيجته غير مؤكدة.", "error");
      activeController.abort();
    });
  }

  resetReport();
  if (!window.AICouncilStream || typeof window.AICouncilStream.run !== "function") {
    setStatus("عميل البحث والمداولة غير متصل في هذه النسخة. لم يتم إرسال أي طلب.", "idle");
  } else if (typeof window.AICouncilStream.isConfigured === "function" && !window.AICouncilStream.isConfigured()) {
    setStatus("الخادم غير مضبوط في إعدادات البناء. الطلبات تبقى محلية ولا يبدأ البحث.", "idle");
  } else {
    setStatus("عنوان الخادم متاح في الإعدادات؛ يلزم تسجيل الدخول وتفعيل الخادم وحصة البحث المجانية قبل التشغيل.", "idle");
  }
})();