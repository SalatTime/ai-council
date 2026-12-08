import { createServices } from "./services.js";
import { renderLayout, showToast } from "./layout.js";

let cached = null;

export async function getServices() {
  if (!cached) cached = await createServices();
  return cached;
}

export async function boot({ active = "", requireAuth = false, roles = [], redirect = true } = {}) {
  let services;
  try {
    services = await getServices();
  } catch (error) {
    console.error(error);
    document.body.prepend(
      Object.assign(document.createElement("div"), {
        className: "alert alert-danger",
        role: "alert",
        textContent: "The app could not start. Check the browser console and the deployment configuration.",
      }),
    );
    return null;
  }

  let session = null;
  let sessionError = null;
  try {
    session = await services.store.getSession();
  } catch (error) {
    sessionError = error;
    console.warn("Session lookup failed", error);
  }

  renderLayout({ active, session, mode: services.mode });

  if (sessionError) {
    const notice = document.createElement("div");
    notice.className = "alert alert-danger";
    notice.setAttribute("role", "alert");
    notice.textContent = "The MatchBrief backend is unavailable. Sign-in and saved data are disabled. Nothing was saved.";
    document.body.prepend(notice);
  }

  document.addEventListener("matchbrief:signout", async () => {
    try {
      await services.store.signOut();
    } finally {
      window.location.href = "index.html";
    }
  });

  if (requireAuth && !session) {
    if (redirect) {
      const next = encodeURIComponent(window.location.pathname.split("/").pop() + window.location.search);
      window.location.href = `sign-in.html?next=${next}`;
    }
    return { services, session: null, authorized: false };
  }

  if (roles.length && session && !roles.includes(session.role) && !(session.labels || []).includes("admin")) {
    if (redirect) {
      window.location.href = session.role === "provider" ? "provider-dashboard.html" : "buyer-dashboard.html";
    }
    return { services, session, authorized: false };
  }

  return { services, session, authorized: true };
}

export function refreshSessionUI(session) {
  const mode = cached?.mode || (session ? "neon" : "demo");
  renderLayout({ active: document.body.dataset.active || "", session, mode });
}

export function toast(message) {
  showToast(message);
}

export function setButtonLoading(button, loading, label = "Working…") {
  if (!button) return;
  if (loading) {
    button.dataset.originalLabel = button.textContent;
    button.disabled = true;
    button.textContent = label;
  } else {
    button.disabled = false;
    if (button.dataset.originalLabel) button.textContent = button.dataset.originalLabel;
  }
}

export function formDataToObject(form) {
  const result = {};
  for (const [key, value] of new FormData(form).entries()) {
    if (result[key] === undefined) result[key] = value;
    else if (Array.isArray(result[key])) result[key].push(value);
    else result[key] = [result[key], value];
  }
  return result;
}

export function checkedValues(form, name) {
  return Array.from(form.querySelectorAll(`input[name="${name}"]:checked`)).map((input) => input.value);
}
