import { boot, setButtonLoading } from "./page-utils.js";
import { isValidEmail } from "./validation.js";
import { alertBox, createEl, showErrors } from "./layout.js";

const { services } = await boot({ active: "sign-in.html" });
const form = document.getElementById("recovery-form");
const alertRegion = document.getElementById("recovery-alert");
const submit = document.getElementById("recovery-submit");

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  alertRegion.hidden = true;
  if (form.honeypot.value) {
    alertRegion.hidden = false;
    alertRegion.replaceChildren(alertBox({ variant: "danger", title: "Request not accepted", message: "Please try again." }));
    return;
  }
  if (!isValidEmail(form.email.value)) {
    showErrors([{ field: "email", message: "Enter a valid email address." }], form);
    return;
  }
  setButtonLoading(submit, true, "Sending…");
  try {
    const result = await services.store.requestPasswordRecovery({ email: form.email.value });
    if (!result.ok) {
      alertRegion.hidden = false;
      alertRegion.replaceChildren(alertBox({
        variant: "danger",
        title: "Recovery not started",
        message: result.errors?.[0]?.message || "The request could not be completed.",
      }));
      return;
    }
    alertRegion.hidden = false;
    alertRegion.replaceChildren(alertBox({
      variant: result.demo ? "warning" : "success",
      title: result.demo ? "Demo mode" : "Check your email",
      message: result.message,
    }));
    if (!result.demo) {
      alertRegion.append(createEl("a", {
        class: "btn btn-primary btn-sm",
        href: `reset-password.html?email=${encodeURIComponent(form.email.value)}`,
        text: "Enter reset code",
      }));
    }
  } catch (error) {
    console.error(error);
    alertRegion.hidden = false;
    alertRegion.replaceChildren(alertBox({
      variant: "danger",
      title: "Recovery not started",
      message: "The request could not be completed. Please try again later.",
    }));
  } finally {
    setButtonLoading(submit, false);
  }
});
