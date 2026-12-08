(() => {
  "use strict";

  const form = document.getElementById("command-form");
  const promptInput = document.getElementById("command-input");
  const modeButtons = Array.from(document.querySelectorAll("[data-mode]"));
  const fileInput = document.getElementById("command-files");
  const attachButton = document.getElementById("command-attach-button");
  const attachmentTray = document.getElementById("command-attachments");
  const reportStatus = document.getElementById("report-status");
  const reportQuery = document.getElementById("report-query");
  const reportTabs = Array.from(document.querySelectorAll("[data-report-tab]"));
  const reportPanels = Array.from(document.querySelectorAll("[data-report-panel]"));
  const commandStorageKey = "ai-council-command-draft-v1";
  let selectedMode = "normal";

  // Load the local-only runtime module. It performs no request until the user
  // explicitly clicks "اختبر الاتصال".
  if (!document.querySelector('script[data-local-engine-module]')) {
    const localEngineScript = document.createElement("script");
    localEngineScript.type = "module";
    localEngineScript.src = "./local-engine-ui.js";
    localEngineScript.dataset.localEngineModule = "true";
    document.head.append(localEngineScript);
  }

  modeButtons.forEach((button) => {
    button.addEventListener("click", () => {
      selectedMode = button.dataset.mode === "deepthink" ? "deepthink" : "normal";
      modeButtons.forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
    });
  });

  if (attachButton && fileInput) {
    attachButton.addEventListener("click", () => fileInput.click());
  }

  if (fileInput && attachmentTray) {
    fileInput.addEventListener("change", () => {
      const files = Array.from(fileInput.files || []);
      attachmentTray.replaceChildren();
      if (files.length === 0) {
        attachmentTray.hidden = true;
        return;
      }

      const note = document.createElement("div");
      note.textContent = "الملفات المختارة تبقى على هذا الجهاز — لا يتم رفعها أو تحليل محتواها في هذه النسخة.";
      note.style.marginBottom = "7px";
      const list = document.createElement("div");
      list.className = "command-file-list";
      files.slice(0, 8).forEach((file) => {
        const chip = document.createElement("span");
        chip.className = "command-file-chip";
        chip.textContent = file.name;
        list.append(chip);
      });
      if (files.length > 8) {
        const extra = document.createElement("span");
        extra.className = "command-file-chip";
        extra.textContent = "+" + (files.length - 8);
        list.append(extra);
      }
      attachmentTray.append(note, list);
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

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = promptInput.value.trim();
      if (!value) {
        if (reportStatus) reportStatus.textContent = "اكتب سؤالك أولًا. لم يتم إرسال أي طلب.";
        promptInput.focus();
        return;
      }

      let saved = false;
      try {
        window.localStorage.setItem(commandStorageKey, value);
        saved = true;
      } catch {
        saved = false;
      }

      if (reportQuery) {
        reportQuery.textContent = "الأمر: " + value + " · النمط: " + (selectedMode === "deepthink" ? "DeepThink" : "Normal");
        reportQuery.hidden = false;
      }

      const localEngine = window.aiCouncilLocalEngine;
      if (localEngine && typeof localEngine.isConnected === "function" && localEngine.isConnected()) {
        if (reportStatus) reportStatus.textContent = "جارٍ إرسال السؤال إلى المحرك المحلي الذي اخترته. لن يتم الاتصال بخادم AI Council أو بمزوّد سحابي.";
        void localEngine.run({
          prompt: value,
          mode: selectedMode,
          attachmentCount: fileInput?.files?.length || 0,
        });
        const overviewTab = reportTabs.find((tab) => tab.dataset.reportTab === "summary");
        if (overviewTab) overviewTab.click();
        document.getElementById("report-canvas")?.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }

      if (reportStatus) {
        reportStatus.textContent = saved
          ? "حُفظ السؤال محليًا فقط. لم يبدأ البحث الفعلي أو الاستدلال لأن المحرك المحلي لم يُربط بعد. افتح إعداد الاتصال واختبر نموذجًا محليًا."
          : "تعذّر حفظ المسودة محليًا. لم يبدأ البحث الفعلي لأن المحرك المحلي غير متصل.";
      }
      document.getElementById("local-engine-settings")?.removeAttribute("hidden");
      document.getElementById("local-engine-toggle")?.setAttribute("aria-expanded", "true");
    });
  }
})();
