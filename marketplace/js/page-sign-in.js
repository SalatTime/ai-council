import { boot, toast, setButtonLoading } from "./page-utils.js";
import { alertBox, showErrors } from "./layout.js";

const { services, session } = await boot({ active: "sign-in.html" });
const form = document.getElementById("sign-in-form");
const alertRegion = document.getElementById("auth-alert");
const submit = document.getElementById("sign-in-submit");
const signedInPanel = document.getElementById("signed-in-panel");
const signInPanel = document.getElementById("sign-in-panel");

function safeNext() {
  const next = new URLSearchParams(window.location.search).get("next") || "";
  if (!next || next.startsWith("http") || next.startsWith("//")) return "";
  return next;
}

function redirectFor(user) {
  const next = safeNext();
  if (next) return next;
  return user?.role === "provider" ? "provider-dashboard.html" : "buyer-dashboard.html";
}

if (session) {
  signedInPanel.hidden = false;
  signInPanel.hidden = true;
}

form.showPassword.addEventListener("change", () => {
  form.password.type = form.showPassword.checked ? "text" : "password";
});

document.querySelector('[data-action="sign-out"]')?.addEventListener("click", async () => {
  await services.store.signOut();
  window.location.reload();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  alertRegion.hidden = true;
  if (form.honeypot.value) {
    alertRegion.hidden = false;
    alertRegion.replaceChildren(alertBox({ variant: "danger", title: "Sign-in failed", message: "Email or password is incorrect." }));
    return;
  }
  if (!form.email.value.trim() || !form.password.value) {
    showErrors([
      ...(!form.email.value.trim() ? [{ field: "email", message: "Enter your email." }] : []),
      ...(!form.password.value ? [{ field: "password", message: "Enter your password." }] : []),
    ], form);
    return;
  }
  setButtonLoading(submit, true, "Signing in…");
  try {
    const result = await services.store.signIn({ email: form.email.value, password: form.password.value });
    if (!result.ok) {
      alertRegion.hidden = false;
      alertRegion.replaceChildren(alertBox({
        variant: "danger",
        title: "Sign-in failed",
        message: result.errors?.[0]?.message || "Email or password is incorrect.",
      }));
      return;
    }
    toast("Signed in.");
    window.location.href = redirectFor(result.user);
  } catch (error) {
    console.error(error);
    alertRegion.hidden = false;
    alertRegion.replaceChildren(alertBox({
      variant: "danger",
      title: "Sign-in failed",
      message: error?.message || "The account could not be signed in. Please try again.",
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
