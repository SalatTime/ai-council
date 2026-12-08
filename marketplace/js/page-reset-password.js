import { boot, toast, setButtonLoading } from "./page-utils.js";
import { validatePassword } from "./validation.js";
import { alertBox, showErrors } from "./layout.js";

const { services } = await boot({ active: "sign-in.html" });
const form = document.getElementById("reset-form");
const alertRegion = document.getElementById("reset-alert");
const submit = document.getElementById("reset-submit");
const params = new URLSearchParams(window.location.search);
const userId = params.get("userId") || "";
const secret = params.get("secret") || "";

if (!userId || !secret) {
  alertRegion.hidden = false;
  alertRegion.replaceChildren(alertBox({
    variant: "danger",
    title: "Recovery link is incomplete",
    message: "Open the recovery link from your email again, or request a new one.",
  }));
  submit.disabled = true;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  alertRegion.hidden = true;
  const errors = validatePassword(form.password.value);
  if (form.password.value !== form.confirmPassword.value) {
    errors.push({ field: "confirmPassword", code: "mismatch", message: "Passwords do not match." });
  }
  if (errors.length) {
    showErrors(errors, form);
    return;
  }
  setButtonLoading(submit, true, "Updating…");
  try {
    const result = await services.store.resetPassword({
      userId,
      secret,
      password: form.password.value,
      passwordAgain: form.confirmPassword.value,
    });
    if (!result.ok) {
      alertRegion.hidden = false;
      alertRegion.replaceChildren(alertBox({
        variant: "danger",
        title: "Password not updated",
        message: result.message || "The recovery link may have expired. Request a new one.",
      }));
      return;
    }
    toast("Password updated. Sign in with your new password.");
    window.location.href = "sign-in.html";
  } catch (error) {
    console.error(error);
    alertRegion.hidden = false;
    alertRegion.replaceChildren(alertBox({
      variant: "danger",
      title: "Password not updated",
      message: "The recovery link may have expired or the backend is not configured. Request a new link.",
    }));
  } finally {
    setButtonLoading(submit, false);
  }
});
