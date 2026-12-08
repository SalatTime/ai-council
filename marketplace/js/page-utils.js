import { createServices } from "./services.js";
import { describeEnvironment, mergeConfig, readRuntimeConfig } from "./config.js";
import { renderLayout, showToast } from "./layout.js";

let cached = null;
let environmentState = null;

export async function getServices() {
  if (!cached) cached = await createServices();
  return cached;
}

function renderStartupFailure(environment) {
  const region = document.createElement("section");
  region.className = "alert alert-danger";
  region.setAttribute("role", "alert");
  region.dataset.environment = environment.state;
  const title = document.createElement("h1");
  title.textContent = environment.title || "MatchBrief could not start";
  const message = document.createElement("p");
  message.textContent = environment.message || "The app could not start. Nothing was saved.";
  region.append(title, message);
  if (environment.problems?.length) {
    const list = document.createElement("ul");
    for (const problem of environment.problems) {
      const item = document.createElement("li");
      item.textContent = problem;
      list.append(item);
    }
    region.append(list);
  }
  document.body.prepend(region);
  return region;
}

export async function boot({ active = "", requireAuth = false, roles = [], redirect = true } = {}) {
  let services;
  try {
    services = await getServices();
  } catch (error) {
    // Fail closed: show the configuration or connection problem, then stop the
    // page instead of letting it continue with a null store.
    console.error(error);
    const attempted = describeEnvironment(mergeConfig(readRuntimeConfig()));
    renderStartupFailure(
      attempted.state === "misconfigured"
        ? attempted
        : { state: "unreachable", title: "MatchBrief could not start", message: error?.message || "The app could not start. Nothing was saved.", problems: [] },
    );
    throw error;
  }

  let session = null;
  let sessionError = null;
  try {
    session = await services.store.getSession();
  } catch (error) {
    sessionError = error;
    console.warn("Session lookup failed", error);
  }

  const databaseVerified =
    typeof services.store.hasDatabaseContact === "function" ? services.store.hasDatabaseContact() : true;
  const environment = describeEnvironment(services.config, { reachable: !sessionError, databaseVerified });
  environmentState = environment.state;
  renderLayout({ active, session, mode: services.mode, status: environmentState });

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
  const mode = cached?.mode || "demo";
  const status = environmentState || (mode === "demo" ? "demo" : "live");
  renderLayout({ active: document.body.dataset.active || "", session, mode, status });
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
