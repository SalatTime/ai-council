/**
 * Shared layout, navigation, session-aware header and accessible UI helpers.
 * All user-provided values are inserted with textContent, never as HTML.
 */
import { DISCLAIMERS, PRODUCT } from "./schemas.js";

const NAV_LINKS = [
  { href: "index.html#how-it-works", label: "How it works" },
  { href: "buyer-request.html", label: "Submit a brief" },
  { href: "providers.html", label: "Provider directory" },
  { href: "pricing.html", label: "Provider plans" },
  { href: "faq.html", label: "FAQ" },
];

const FOOTER_LINKS = {
  Buyers: [
    { href: "buyer-request.html", label: "Submit a brief" },
    { href: "buyer-dashboard.html", label: "Buyer dashboard" },
    { href: "index.html#matching", label: "How matching works" },
    { href: "faq.html", label: "Buyer FAQ" },
  ],
  Providers: [
    { href: "providers.html", label: "Provider directory" },
    { href: "provider-onboarding.html", label: "Create a free profile" },
    { href: "pricing.html", label: "Plans & credits" },
    { href: "provider-dashboard.html", label: "Provider dashboard" },
  ],
  Company: [
    { href: "contact.html", label: "Contact" },
    { href: "contact.html#report-abuse", label: "Report abuse" },
    { href: "terms.html", label: "Terms of use" },
    { href: "privacy.html", label: "Privacy notice" },
    { href: "security.html", label: "Security & trust" },
  ],
};

function el(tag, attributes = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value);
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function link(item) {
  return el("a", { href: item.href, text: item.label });
}

export function renderLayout({ active = "", session = null, mode = "demo", status = null } = {}) {
  const header = document.getElementById("site-header");
  const footer = document.getElementById("site-footer");
  const bannerRegion = document.getElementById("banner-region");

  if (bannerRegion) {
    bannerRegion.replaceChildren();
    const pilot = el("div", { class: "setup-banner pilot-banner", role: "status" }, [
      el("div", { class: "container" }, [
        el("strong", { text: "Pilot preview" }),
        " Not a production service. Provider plans are informational, payments are disabled and no card or checkout is available.",
      ]),
    ]);
    bannerRegion.append(pilot);
    const environment = status || (mode === "demo" ? "demo" : "live");
    if (environment === "demo") {
      bannerRegion.append(
        el("div", { class: "demo-banner", role: "status" }, [
          el("div", { class: "container" }, [
            el("span", {}, [el("strong", { text: "Demo data" }), " This local sandbox uses fictitious sample providers. Nothing is saved to a remote database."]),
            el("a", { href: "sign-in.html", text: "Connect a backend or try the demo →" }),
          ]),
        ]),
      );
    } else if (environment === "unreachable" || environment === "misconfigured") {
      bannerRegion.append(
        el("div", { class: "demo-banner", role: "alert", "data-environment": environment }, [
          el("div", { class: "container" }, [
            el("strong", { text: environment === "unreachable" ? "Backend unavailable" : "Configuration blocked" }),
            environment === "unreachable"
              ? " A backend is configured but could not be reached. Nothing is being saved and demo data is not shown while a backend is configured."
              : " The public configuration is incomplete or unsafe, so the app stopped before connecting. Nothing is being saved.",
          ]),
        ]),
      );
    } else if (environment === "auth-only") {
      bannerRegion.append(
        el("div", { class: "setup-banner", role: "status", "data-environment": "auth-only" }, [
          el("div", {
            class: "container",
            text: "Neon Auth is reachable. Database access is verified when you sign in or perform a permitted action; nothing has been read from or written to the database yet.",
          }),
        ]),
      );
    } else if (mode === "neon") {
      bannerRegion.append(
        el("div", { class: "setup-banner", role: "status", "data-environment": "live" }, [
          el("div", { class: "container", text: "Neon staging is connected. Accounts and briefs are stored in the database. Email verification is required, and contact details are shared only after you approve a specific intro." }),
        ]),
      );
    } else {
      bannerRegion.append(
        el("div", { class: "setup-banner", role: "status", "data-environment": "live" }, [
          el("div", { class: "container", text: "Legacy connected workspace mode. Contact sharing and provider distribution remain disabled until the protected server functions are verified." }),
        ]),
      );
    }
  }

  if (header) {
    const nav = el("nav", { class: "primary-nav", "aria-label": "Primary" }, NAV_LINKS.map(link));
    const mobileNav = el("nav", { class: "mobile-nav", id: "mobile-nav", "aria-label": "Mobile" }, [
      ...NAV_LINKS.map(link),
      el("div", { class: "mobile-actions" }, [
        el("a", { class: "btn btn-secondary", href: "sign-in.html", text: "Sign in", "data-auth": "guest" }),
        el("a", { class: "btn btn-primary", href: "sign-up.html", text: "Create account", "data-auth": "guest" }),
      ]),
    ]);
    const toggle = el("button", {
      class: "nav-toggle",
      type: "button",
      "aria-label": "Open navigation",
      "aria-expanded": "false",
      "aria-controls": "mobile-nav",
    }, [el("span", { "aria-hidden": "true" })]);
    toggle.addEventListener("click", () => {
      const open = mobileNav.classList.toggle("is-open");
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
    });

    header.append(
      el("div", { class: "container header-inner" }, [
        el("a", { class: "brand", href: "index.html", "aria-label": `${PRODUCT.name} home` }, [
          el("span", { class: "brand-mark", "aria-hidden": "true", text: "MB" }),
          el("span", { text: PRODUCT.name }),
        ]),
        nav,
        el("div", { class: "header-actions" }, [
          el("a", { class: "btn btn-ghost", href: "sign-in.html", text: "Sign in", "data-auth": "guest" }),
          el("a", { class: "btn btn-primary", href: "sign-up.html", text: "Create account", "data-auth": "guest" }),
          el("a", { class: "btn btn-ghost", href: "buyer-dashboard.html", text: "Buyer dashboard", "data-auth": "buyer both", hidden: "" }),
          el("a", { class: "btn btn-ghost", href: "provider-dashboard.html", text: "Provider dashboard", "data-auth": "provider both", hidden: "" }),
          el("button", { class: "btn btn-secondary btn-sm", type: "button", text: "Sign out", "data-auth": "buyer provider both", "data-action": "sign-out", hidden: "" }),
        ]),
        toggle,
      ]),
      el("div", { class: "container" }, [mobileNav]),
    );

    header.querySelectorAll(".primary-nav a").forEach((anchor) => {
      if (active && anchor.getAttribute("href") === active) anchor.setAttribute("aria-current", "page");
    });
    header.querySelector('[data-action="sign-out"]')?.addEventListener("click", () => {
      document.dispatchEvent(new CustomEvent("matchbrief:signout"));
    });
  }

  if (footer) {
    const columns = Object.entries(FOOTER_LINKS).map(([title, links]) =>
      el("div", { class: "footer-col" }, [
        el("h4", { text: title }),
        ...links.map(link),
      ]),
    );
    footer.append(
      el("div", { class: "container" }, [
        el("div", { class: "footer-main" }, [
          el("div", { class: "footer-brand" }, [
            el("a", { class: "brand", href: "index.html" }, [
              el("span", { class: "brand-mark", "aria-hidden": "true", text: "MB" }),
              el("span", { text: PRODUCT.name }),
            ]),
            el("p", { text: PRODUCT.tagline }),
            el("p", { class: "footer-disclaimer", text: DISCLAIMERS.independentProviders }),
          ]),
          ...columns,
        ]),
        el("div", { class: "footer-bottom" }, [
          el("span", { text: `© ${new Date().getFullYear()} ${PRODUCT.name}. All rights reserved.` }),
          el("span", { text: "Global service matching. English (global). No payments are processed in this pilot." }),
        ]),
      ]),
    );
  }

  setSessionUI(session);
}

export function setSessionUI(session) {
  const role = session?.role || "guest";
  document.querySelectorAll("[data-auth]").forEach((node) => {
    const allowed = node.getAttribute("data-auth").split(/\s+/);
    const visible = allowed.includes("any") || allowed.includes(role) || (role === "guest" && allowed.includes("guest"));
    node.hidden = !visible;
  });
  document.querySelectorAll("[data-session-name]").forEach((node) => {
    node.textContent = session?.name || session?.email || "";
  });
}

export function showToast(message, { duration = 4200 } = {}) {
  let region = document.getElementById("toast-region");
  if (!region) {
    region = el("div", { class: "toast-region", id: "toast-region", "aria-live": "polite", "aria-atomic": "true" });
    document.body.append(region);
  }
  const toast = el("div", { class: "toast", role: "status", text: message });
  region.append(toast);
  window.setTimeout(() => toast.remove(), duration);
}

export function openModal({ title, description = "", content = null, actions = [], labelledBy = "modal-title" }) {
  const previousFocus = document.activeElement;
  const backdrop = el("div", { class: "modal-backdrop" });
  const dialog = el("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-labelledby": labelledBy });
  dialog.append(el("h2", { id: labelledBy, text: title }));
  if (description) dialog.append(el("p", { class: "muted", text: description }));
  if (content) dialog.append(content);
  const actionRow = el("div", { class: "modal-actions" });
  for (const action of actions) {
    const button = el("button", {
      class: action.className || "btn btn-secondary",
      type: "button",
      text: action.label,
    });
    button.addEventListener("click", () => {
      if (action.onClick) action.onClick();
      if (action.close !== false) close();
    });
    actionRow.append(button);
  }
  dialog.append(actionRow);
  backdrop.append(dialog);
  document.body.append(backdrop);
  const focusable = dialog.querySelector("button, a, input, select, textarea");
  focusable?.focus();

  function onKeydown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
    if (event.key === "Tab") {
      const items = Array.from(dialog.querySelectorAll("button, a, input, select, textarea")).filter((item) => !item.disabled);
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }
  document.addEventListener("keydown", onKeydown);
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) close();
  });
  function close() {
    document.removeEventListener("keydown", onKeydown);
    backdrop.remove();
    if (previousFocus instanceof HTMLElement) previousFocus.focus();
  }
  return { close, dialog };
}

export function confirmDialog({ title, message, confirmLabel = "Confirm", danger = false }) {
  return new Promise((resolve) => {
    openModal({
      title,
      description: message,
      actions: [
        { label: "Cancel", className: "btn btn-ghost", onClick: () => resolve(false) },
        { label: confirmLabel, className: danger ? "btn btn-danger" : "btn btn-primary", onClick: () => resolve(true) },
      ],
    });
  });
}

export function formatDate(value, { locale = "en-GB", withTime = false } = {}) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit", timeZoneName: "short" } : {}),
  }).format(date);
}

export function formatRelativeDays(value, now = Date.now()) {
  if (!value) return "—";
  const date = new Date(value).getTime();
  if (Number.isNaN(date)) return "—";
  const days = Math.round((date - now) / 86400000);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  if (days > 0) return `in ${days} days`;
  return `${Math.abs(days)} days ago`;
}

export function money(value, currency = "USD", locale = "en-US") {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 0 }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString(locale)}`;
  }
}

export function setMeta({ title, description, canonical, type = "website", image = "assets/og-cover.svg" }) {
  if (title) document.title = title;
  const set = (selector, attribute, value) => {
    if (!value) return;
    let node = document.head.querySelector(selector);
    if (!node) {
      node = document.createElement("meta");
      const nameMatch = selector.match(/\[(?:name|property)="([^"]+)"\]/);
      if (selector.includes("property=")) node.setAttribute("property", nameMatch?.[1] || "");
      else node.setAttribute("name", nameMatch?.[1] || "");
      document.head.append(node);
    }
    node.setAttribute(attribute, value);
  };
  if (description) {
    set('meta[name="description"]', "content", description);
    set('meta[property="og:description"]', "content", description);
    set('meta[name="twitter:description"]', "content", description);
  }
  if (title) {
    set('meta[property="og:title"]', "content", title);
    set('meta[name="twitter:title"]', "content", title);
  }
  set('meta[property="og:type"]', "content", type);
  set('meta[property="og:image"]', "content", image);
  set('meta[name="twitter:image"]', "content", image);
  if (canonical) {
    let linkNode = document.head.querySelector('link[rel="canonical"]');
    if (!linkNode) {
      linkNode = document.createElement("link");
      linkNode.rel = "canonical";
      document.head.append(linkNode);
    }
    linkNode.href = canonical;
    set('meta[property="og:url"]', "content", canonical);
  }
}

export function queryParam(name, fallback = "") {
  return new URLSearchParams(window.location.search).get(name) || fallback;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function downloadFile(filename, content, type = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function debounce(fn, wait = 200) {
  let timer = null;
  return (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), wait);
  };
}

export function createEl(tag, attributes = {}, children = []) {
  return el(tag, attributes, children);
}

export function fieldError(input, message) {
  if (!input) return;
  const field = input.closest(".field") || input.parentElement;
  let error = field?.querySelector(".error[data-for='" + input.id + "']");
  if (!error && field) {
    error = el("p", { class: "error", "data-for": input.id });
    field.append(error);
  }
  if (message) {
    input.setAttribute("aria-invalid", "true");
    if (error) {
      error.textContent = message;
      input.setAttribute("aria-describedby", error.id || "");
      if (!error.id) {
        error.id = `${input.id}-error`;
        input.setAttribute("aria-describedby", error.id);
      }
    }
  } else {
    input.removeAttribute("aria-invalid");
    if (error) error.remove();
  }
}

export function showErrors(errors, form) {
  if (!form) return;
  form.querySelectorAll("[aria-invalid='true']").forEach((input) => input.removeAttribute("aria-invalid"));
  form.querySelectorAll(".error[data-for]").forEach((node) => node.remove());
  for (const error of errors || []) {
    const input = form.querySelector(`[name="${error.field}"]`) || form.querySelector(`#${error.field}`);
    if (input) fieldError(input, error.message);
  }
  const first = form.querySelector("[aria-invalid='true']");
  first?.focus();
}

export function setLoading(button, loading, label = "Working…") {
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

export function emptyState({ title, message, actionHref, actionLabel }) {
  return el("div", { class: "empty-state" }, [
    el("h3", { text: title }),
    el("p", { text: message }),
    actionHref ? el("a", { class: "btn btn-primary", href: actionHref, text: actionLabel }) : null,
  ]);
}

export function alertBox({ variant = "info", title, message }) {
  return el("div", { class: `alert alert-${variant}`, role: variant === "danger" ? "alert" : "status" }, [
    el("div", {}, [title ? el("strong", { text: title }) : null, el("span", { text: message })]),
  ]);
}
