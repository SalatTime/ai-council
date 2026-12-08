export const COUNCIL_STAGES = Object.freeze([
  { id: "analysis", label: "التحليل المستقل" },
  { id: "critique", label: "النقد وكشف الثغرات" },
  { id: "alternatives", label: "البدائل والاحتمالات" },
  { id: "synthesis", label: "تركيب الخلاصة" },
]);

const MAX_PROMPT_CHARS = 8_000;
const MAX_MODEL_OUTPUT_CHARS = 8_000;
const MAX_MODEL_COUNT = 100;

function isPrivateIpv4(hostname) {
  const parts = hostname.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return false;
  const octets = parts.map(Number);
  if (octets.some((part) => part < 0 || part > 255)) return false;
  const [a, b] = octets;
  // Reject IPv4 link-local space (including cloud metadata endpoints).
  if (a === 169 && b === 254) return false;
  return a === 127 ||
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31);
}

function isPrivateIpv6(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  // Accept IPv6 loopback and unique-local addresses, but not link-local interfaces.
  return host === "::1" || host.startsWith("fc") || host.startsWith("fd");
}

function isLoopbackHost(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/.test(host);
}

function isAllowedLocalHost(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return isLoopbackHost(host) ||
    host.endsWith(".local") ||
    isPrivateIpv4(host) ||
    isPrivateIpv6(host);
}

/**
 * Accept only an endpoint that resolves to a local or loopback address space.
 * Public model APIs are intentionally rejected: prompts must stay on-device/LAN.
 */
export function normalizeLocalEndpoint(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("LOCAL_ENDPOINT_REQUIRED");
  }

  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("LOCAL_ENDPOINT_INVALID");
  }

  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error("LOCAL_ENDPOINT_INVALID");
  }

  if (!isAllowedLocalHost(url.hostname)) {
    throw new Error("LOCAL_ENDPOINT_REQUIRED");
  }

  const addressSpace = isLoopbackHost(url.hostname) ? "loopback" : "local";
  return {
    endpoint: url.origin.replace(/\/$/, ""),
    addressSpace,
  };
}

function isCloudModel(model) {
  const cloudToken = /(^|[/:_-])cloud($|[/:_-])/i;
  const modelId = String(model?.id || "");
  const owner = String(model?.ownedBy || "");
  return cloudToken.test(modelId) || cloudToken.test(owner);
}

function normalizeModelList(payload) {
  const source = Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload?.models)
      ? payload.models
      : null;

  if (!source) throw new Error("LOCAL_ENGINE_INVALID_MODEL_LIST");

  const models = source
    .map((item) => {
      const id = typeof item?.id === "string" ? item.id.trim()
        : typeof item?.name === "string" ? item.name.trim()
          : "";
      return id ? { id, ownedBy: typeof item?.owned_by === "string" ? item.owned_by : "local" } : null;
    })
    .filter(Boolean)
    .filter((model) => !isCloudModel(model))
    .slice(0, MAX_MODEL_COUNT);

  return models;
}

function textFromCompletion(payload) {
  const message = payload?.choices?.[0]?.message?.content ??
    payload?.message?.content ??
    payload?.response;

  if (typeof message === "string") return message.trim();
  if (Array.isArray(message)) {
    return message
      .filter((part) => part && (part.type === "text" || typeof part.text === "string"))
      .map((part) => String(part.text || ""))
      .join("\n")
      .trim();
  }
  return "";
}

export class LocalModelClient {
  constructor({ endpoint, fetchImpl = globalThis.fetch } = {}) {
    const normalized = normalizeLocalEndpoint(endpoint);
    if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");

    this.endpoint = normalized.endpoint;
    this.addressSpace = normalized.addressSpace;
    this.fetchImpl = fetchImpl;
  }

  async request(path, { method = "GET", body, signal } = {}) {
    let response;
    try {
      response = await this.fetchImpl(this.endpoint + path, {
        method,
        mode: "cors",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal,
        targetAddressSpace: this.addressSpace,
        headers: body === undefined ? undefined : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      if (signal?.aborted || error?.name === "AbortError") throw error;
      throw new Error("LOCAL_ENGINE_UNREACHABLE");
    }

    if (!response || response.ok !== true) {
      const status = Number.isInteger(response?.status) ? response.status : 0;
      throw new Error("LOCAL_ENGINE_HTTP_" + status);
    }

    try {
      return await response.json();
    } catch {
      throw new Error("LOCAL_ENGINE_INVALID_RESPONSE");
    }
  }

  async listModels({ signal } = {}) {
    const payload = await this.request("/v1/models", { signal });
    const models = normalizeModelList(payload);
    if (models.length === 0) throw new Error("LOCAL_ENGINE_NO_MODELS");
    return models;
  }

  async complete({ model, messages, mode = "normal", signal } = {}) {
    if (typeof model !== "string" || !model.trim() || model.length > 256) {
      throw new Error("LOCAL_ENGINE_MODEL_REQUIRED");
    }
    if (isCloudModel({ id: model })) {
      throw new Error("LOCAL_ENGINE_CLOUD_MODEL_BLOCKED");
    }
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > 12) {
      throw new Error("LOCAL_ENGINE_MESSAGES_INVALID");
    }
    if (!["normal", "deepthink"].includes(mode)) throw new Error("LOCAL_ENGINE_MODE_INVALID");

    const payload = await this.request("/v1/chat/completions", {
      method: "POST",
      signal,
      body: {
        model,
        messages,
        stream: false,
        temperature: mode === "deepthink" ? 0.2 : 0.35,
        max_tokens: mode === "deepthink" ? 2048 : 1024,
      },
    });

    const answer = textFromCompletion(payload);
    if (!answer) throw new Error("LOCAL_ENGINE_EMPTY_RESPONSE");
    return answer.slice(0, MAX_MODEL_OUTPUT_CHARS);
  }
}

function buildStageMessages(stage, prompt, completed) {
  const context = completed.map((item) => item.label + ":\n" + item.answer).join("\n\n");
  const instructions = {
    analysis: "أنت عضو مستقل في مجلس AI Council. حلّل السؤال من الصفر، افصل الحقائق عن الافتراضات، واذكر عدم اليقين. لا تدّعِ بحثًا أو مصادر خارجية.",
    critique: "أنت المراجع الناقد. افحص التحليل السابق، وابحث عن الأخطاء والافتراضات الخفية والنقاط التي تحتاج دليلًا. لا توافق لمجرد المجاملة.",
    alternatives: "أنت عضو يبتكر بدائل. اقترح تفسيرات أو حلولًا مختلفة، وقارن شروط نجاحها ومخاطرها بوضوح.",
    synthesis: "أنت مقرر المجلس. اكتب خلاصة متوازنة ومباشرة، وادمج التحليل والنقد والبدائل، واحتفظ بالاعتراضات ونقاط عدم اليقين.",
  };

  const promptText = "السؤال الأصلي:\n" + prompt;
  const previous = context ? "\n\nمخرجات المراحل السابقة:\n" + context : "";
  return [
    { role: "system", content: instructions[stage.id] + " أجب باللغة العربية ما لم يطلب المستخدم لغة أخرى." },
    { role: "user", content: promptText + previous },
  ];
}

/**
 * Runs four sequential roles through one selected local model.
 * This is a multi-perspective workflow, not multi-provider consensus.
 */
export async function runCouncilStages({
  client,
  model,
  models,
  prompt,
  mode = "normal",
  signal,
  onStage,
} = {}) {
  if (!client || typeof client.complete !== "function") throw new Error("LOCAL_ENGINE_CLIENT_REQUIRED");
  if (typeof model !== "string" || !model.trim()) throw new Error("LOCAL_ENGINE_MODEL_REQUIRED");
  if (typeof prompt !== "string" || !prompt.trim()) throw new Error("PROMPT_REQUIRED");
  if (prompt.length > MAX_PROMPT_CHARS) throw new Error("PROMPT_TOO_LARGE");
  if (!["normal", "deepthink"].includes(mode)) throw new Error("LOCAL_ENGINE_MODE_INVALID");

  const selectedModels = Object.fromEntries(
    COUNCIL_STAGES.map((stage) => {
      const selected = models?.[stage.id] || model;
      if (typeof selected !== "string" || !selected.trim()) {
        throw new Error("LOCAL_ENGINE_MODEL_REQUIRED");
      }
      if (isCloudModel({ id: selected })) {
        throw new Error("LOCAL_ENGINE_CLOUD_MODEL_BLOCKED");
      }
      return [stage.id, selected.trim()];
    }),
  );

  const completed = [];
  for (let index = 0; index < COUNCIL_STAGES.length; index += 1) {
    if (signal?.aborted) {
      const abortError = new Error("The local Council run was cancelled.");
      abortError.name = "AbortError";
      throw abortError;
    }

    const stage = COUNCIL_STAGES[index];
    await onStage?.({ id: stage.id, label: stage.label, index, total: COUNCIL_STAGES.length, status: "running" });

    const answer = await client.complete({
      model: selectedModels[stage.id],
      messages: buildStageMessages(stage, prompt.trim(), completed),
      mode,
      signal,
    });

    if (signal?.aborted) {
      const abortError = new Error("The local Council run was cancelled.");
      abortError.name = "AbortError";
      throw abortError;
    }
    if (typeof answer !== "string" || !answer.trim()) throw new Error("LOCAL_ENGINE_EMPTY_RESPONSE");

    const result = {
      id: stage.id,
      label: stage.label,
      answer: answer.trim().slice(0, MAX_MODEL_OUTPUT_CHARS),
      model: selectedModels[stage.id],
    };
    completed.push(result);
    await onStage?.({ ...result, index, total: COUNCIL_STAGES.length, status: "completed" });
  }

  return completed;
}
