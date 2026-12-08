import { boot, toast, setButtonLoading } from "./page-utils.js";
import { validatePassword } from "./validation.js";
import { alertBox, showErrors } from "./layout.js";

const { services } = await boot({ active: "sign-in.html" });
const form = document.getElementById("reset-form");
const alertRegion = document.getElementById("reset-alert");
const submit = document.getElementById("reset-submit");
const params = new URLSearchParams(window.location.search);
const email = (params.get("email") || "").trim().toLowerCase();

if (email) {
  document.getElementById("reset-email").textContent = email;
} else {
  alertRegion.hidden = false;
  alertRegion.replaceChildren(alertBox({
    variant: "danger",
    title: "Reset email is missing",
    message: "Request a new reset code from the forgot-password page and open the reset page from there.",
  }));
  submit.disabled = true;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  alertRegion.hidden = true;
  const errors = [];
  if (!form.otp.value.trim()) {
    errors.push({ field: "otp", code: "required", message: "Enter the reset code from your email." });
  }
  errors.push(...validatePassword(form.password.value));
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
      email,
      otp: form.otp.value.trim(),
      password: form.password.value,
    });
    if (!result.ok) {
      alertRegion.hidden = false;
      alertRegion.replaceChildren(alertBox({
        variant: "danger",
        title: "Password not updated",
        message: result.errors?.[0]?.message || result.message || "The reset code may have expired. Request a new one.",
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
      message: error?.message || "The reset code may have expired or the backend is unavailable. Request a new code.",
    }));
  } finally {
    setButtonLoading(submit, false);
  }
});
