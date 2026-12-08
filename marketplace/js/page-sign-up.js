import { boot, toast, setButtonLoading } from "./page-utils.js";
import { isValidEmail, validatePassword } from "./validation.js";
import { alertBox, showErrors } from "./layout.js";

const { services } = await boot({ active: "sign-up.html" });
if (services.mode !== "demo") {
  document.getElementById("demo-buyer")?.closest(".panel")?.remove();
}
const form = document.getElementById("sign-up-form");
const alertRegion = document.getElementById("auth-alert");
const submit = document.getElementById("sign-up-submit");
const verifyPanel = document.getElementById("verify-panel");
const verifyForm = document.getElementById("verify-form");
const verifyEmail = document.getElementById("verify-email");
const verifyAlert = document.getElementById("verify-alert");
const verifySubmit = document.getElementById("verify-submit");
const resendButton = document.getElementById("resend-otp");
let pendingVerification = null;

const params = new URLSearchParams(window.location.search);
const requestedRole = params.get("role");
if (requestedRole === "provider") {
  form.querySelector('input[name="role"][value="provider"]').checked = true;
}

function safeNext() {
  const next = params.get("next") || "";
  if (!next || next.startsWith("http") || next.startsWith("//")) return "";
  return next;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  alertRegion.hidden = true;
  const role = form.querySelector('input[name="role"]:checked')?.value || "buyer";
  const errors = [];
  if (!form.name.value.trim() || form.name.value.trim().length > 80) {
    errors.push({ field: "name", message: "Enter your name (80 characters or fewer)." });
  }
  if (!isValidEmail(form.email.value)) {
    errors.push({ field: "email", message: "Enter a valid email address." });
  }
  errors.push(...validatePassword(form.password.value));
  if (form.password.value !== form.confirmPassword.value) {
    errors.push({ field: "confirmPassword", message: "Passwords do not match." });
  }
  if (!form.consentTerms.checked) {
    errors.push({ field: "consentTerms", message: "Accept the terms of use to continue." });
  }
  if (!form.consentPrivacy.checked) {
    errors.push({ field: "consentPrivacy", message: "Acknowledge the privacy notice to continue." });
  }
  if (form.honeypot.value) {
    errors.push({ field: "honeypot", message: "This submission could not be accepted." });
  }
  if (errors.length) {
    showErrors(errors, form);
    return;
  }

  setButtonLoading(submit, true, "Creating account…");
  try {
    const result = await services.store.signUp({
      email: form.email.value,
      password: form.password.value,
      name: form.name.value,
      role,
    });
    if (!result.ok) {
      alertRegion.hidden = false;
      alertRegion.replaceChildren(alertBox({
        variant: "danger",
        title: "Account not created",
        message: result.errors?.map((error) => error.message).join(" ") || "Please review the form and try again.",
      }));
      showErrors(result.errors || [], form);
      return;
    }
    if (result.requiresVerification) {
      pendingVerification = { email: form.email.value, role, name: form.name.value };
      form.hidden = true;
      verifyPanel.hidden = false;
      verifyEmail.textContent = pendingVerification.email;
      verifyAlert.hidden = false;
      verifyAlert.replaceChildren(alertBox({
        variant: "info",
        title: "Check your email",
        message: result.message || "Enter the verification code sent to your email.",
      }));
      verifyForm.otp.focus();
      return;
    }
    if (result.needsProfile) {
      toast(result.message || "Account created. Sign in to finish setting up your profile.");
      window.location.href = "sign-in.html";
      return;
    }
    toast("Account created.");
    const next = safeNext();
    if (next) window.location.href = next;
    else window.location.href = role === "provider" ? "provider-onboarding.html" : "buyer-dashboard.html";
  } catch (error) {
    console.error(error);
    alertRegion.hidden = false;
    alertRegion.replaceChildren(alertBox({
      variant: "danger",
      title: "Account not created",
      message: error?.message || "The account could not be created. Please try again.",
    }));
  } finally {
    setButtonLoading(submit, false);
  }
});

document.getElementById("demo-buyer")?.addEventListener("click", async () => {
  const result = await services.store.startDemoSession("buyer");
  if (result.ok) window.location.href = "buyer-dashboard.html";
  else toast("The demo buyer session could not be started.");
});

document.getElementById("demo-provider")?.addEventListener("click", async () => {
  const result = await services.store.startDemoSession("provider");
  if (result.ok) window.location.href = "provider-dashboard.html";
  else toast("The demo provider session could not be started.");
});

verifyForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!pendingVerification) return;
  const otp = verifyForm.otp.value.trim();
  if (!otp) {
    showErrors([{ field: "otp", message: "Enter the code from your email." }], verifyForm);
    return;
  }
  setButtonLoading(verifySubmit, true, "Verifying…");
  try {
    const result = await services.store.verifyEmail({
      email: pendingVerification.email,
      otp,
      role: pendingVerification.role,
      name: pendingVerification.name,
    });
    if (!result.ok) {
      verifyAlert.hidden = false;
      verifyAlert.replaceChildren(alertBox({
        variant: "danger",
        title: "Email not verified",
        message: result.errors?.[0]?.message || "The code could not be verified. Request a new code and try again.",
      }));
      return;
    }
    toast("Email verified.");
    const next = safeNext();
    if (next) window.location.href = next;
    else window.location.href = pendingVerification.role === "provider" ? "provider-onboarding.html" : "buyer-dashboard.html";
  } catch (error) {
    verifyAlert.hidden = false;
    verifyAlert.replaceChildren(alertBox({
      variant: "danger",
      title: "Email not verified",
      message: error?.message || "The code could not be verified. Please try again.",
    }));
  } finally {
    setButtonLoading(verifySubmit, false);
  }
});

resendButton?.addEventListener("click", async () => {
  if (!pendingVerification) return;
  setButtonLoading(resendButton, true, "Sending…");
  try {
    const result = await services.store.resendVerification({ email: pendingVerification.email });
    toast(result.ok ? "A new code was requested." : (result.errors?.[0]?.message || "The code could not be resent."));
  } catch (error) {
    toast(error?.message || "The code could not be resent.");
  } finally {
    setButtonLoading(resendButton, false);
  }
});
