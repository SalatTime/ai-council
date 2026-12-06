
(() => {
  "use strict";

  const form = document.getElementById("command-form");
  const promptInput = document.getElementById("command-input");
  const modeToggle = document.getElementById("mode-toggle");
  const modeMenu = document.getElementById("mode-menu");
  const modeLabel = document.getElementById("mode-label");
  const fileInput = document.getElementById("command-files");
  const attachButton = document.getElementById("command-attach-button");
  const attachmentTray = document.getElementById("command-attachments");
  const reportStatus = document.getElementById("report-status");
  const reportQuery = document.getElementById("report-query");
  const reportTabs = Array.from(document.querySelectorAll("[data-report-tab]"));
  const reportPanels = Array.from(document.querySelectorAll("[data-report-panel]"));
  const commandStorageKey = "ai-council-command-draft-v1";
  let selectedMode = "normal";

  if (modeToggle && modeMenu) {
    modeToggle.addEventListener("click", () => {
      const opening = modeMenu.hidden;
      modeMenu.hidden = !opening;
      modeToggle.setAttribute("aria-expanded", String(opening));
    });

    modeMenu.querySelectorAll("[data-mode]").forEach((button) => {
      button.addEventListener("click", () => {
        selectedMode = button.dataset.mode === "deepthink" ? "deepthink" : "normal";
        if (modeLabel) modeLabel.textContent = selectedMode === "deepthink" ? "DeepThink" : "Normal";
        modeMenu.querySelectorAll("[data-mode]").forEach((item) => {
          item.setAttribute("aria-pressed", String(item === button));
        });
        modeMenu.hidden = true;
        modeToggle.setAttribute("aria-expanded", "false");
      });
    });

    document.addEventListener("click", (event) => {
      if (modeMenu.hidden) return;
      if (modeMenu.contains(event.target) || modeToggle.contains(event.target)) return;
      modeMenu.hidden = true;
      modeToggle.setAttribute("aria-expanded", "false");
    });
  }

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
      note.textContent = "ملفات مختارة على هذا الجهاز فقط — لم يتم رفعها أو إرسالها.";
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
        if (reportStatus) reportStatus.textContent = "اكتب سؤالك أولًا. لن يتم إرسال أي طلب.";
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
        reportQuery.textContent = "الأمر المحفوظ: " + value + " · النمط: " + (selectedMode === "deepthink" ? "DeepThink" : "Normal");
        reportQuery.hidden = false;
      }
      if (reportStatus) {
        reportStatus.textContent = saved
          ? "تم حفظ الأمر محليًا فقط. لم يبدأ البحث الفعلي لأن اتصال الخادم ومحركات البحث غير مفعّل."
          : "تعذّر حفظ الأمر في التخزين المحلي. لم يبدأ البحث الفعلي لأن الاتصال غير مفعّل.";
      }

      const overviewTab = reportTabs.find((tab) => tab.dataset.reportTab === "summary");
      if (overviewTab) overviewTab.click();
      document.getElementById("report-canvas")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }
})();
