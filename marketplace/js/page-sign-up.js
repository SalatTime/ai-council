import { boot, toast, setButtonLoading } from "./page-utils.js";
import { isValidEmail, validatePassword } from "./validation.js";
import { alertBox, showErrors } from "./layout.js";

const { services } = await boot({ active: "sign-up.html" });
const form = document.getElementById("sign-up-form");
const alertRegion = document.getElementById("auth-alert");
const submit = document.getElementById("sign-up-submit");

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
