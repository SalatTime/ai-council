import { sanitizePublicSearchQuery } from "./public-search-query.js";

export const MAX_TAVILY_SEARCH_QUERY_CHARS = 512;

/**
 * Quarantined Tavily Researcher candidate metadata.
 *
 * No network adapter is wired into the Worker. This descriptor exists so the
 * candidate, its exact limits and its unresolved blockers are visible without
 * activating a provider or creating a quota window.
 */
export const TAVILY_CANDIDATE = Object.freeze({
  providerId: "tavily",
  displayName: "Tavily Researcher (Free)",
  adapterId: "tavily-search-candidate",
  modelId: "tavily-search-basic",
  familyId: "tavily-search",
  envSecretName: "TAVILY_API_KEY",
  allowedDataClassification: "PUBLIC_SEARCH_QUERY",
  maxQueryCharacters: MAX_TAVILY_SEARCH_QUERY_CHARS,
  searchDepth: "basic",
  monthlyCreditAllowance: 1000,
  basicSearchCreditCost: 1,
  advancedSearchCreditCost: 2,
  networkDispatchEnabled: false,
  quotaWindowCreated: false,
});

export const TAVILY_CANDIDATE_BLOCKERS = Object.freeze([
  "LEDGER_QUOTA_UNIT_CREDITS_UNSUPPORTED",
  "MONTHLY_1000_CREDIT_HARD_STOP_NOT_PROVEN",
  "PAY_AS_YOU_GO_TOGGLE_AND_SPEND_LOCK_UNVERIFIED",
  "ACCOUNT_PLAN_QUOTA_AND_RESET_UNVERIFIED",
  "PRIVACY_QUERY_IMPROVEMENT_AND_THIRD_PARTY_INDEX_DISCLOSURE_UNRESOLVED",
  "NO_QUOTA_WINDOW_OR_ACCOUNT_EVIDENCE",
]);

const URL_PATTERNS = [
  /\b(?:https?|ftp):\/\/\S+/i,
  /\bwww\.\S+/i,
  /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|ai|app|gov|edu|co|uk|de|fr|info|biz|me|tv|xyz)\b/i,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/,
];

const TOKEN_PATTERNS = [
  /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{30,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|cf_[A-Za-z0-9_-]{20,})\b/i,
  /\b(?:AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|ya29\.[A-Za-z0-9_-]{10,})\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\bBearer\s+[A-Za-z0-9._~-]{8,}\b/i,
  /\b(?:api[_-]?key|secret|token|password|passcode|authorization)\s*[:=]\s*\S+/i,
];

const PERSONAL_IDENTIFIER_PATTERNS = [
  /\b(?:my|our)\s+(?:full name|name|home address|address|phone|phone number|email|e-mail|ip address|username|account|order|invoice|ticket|booking|reservation|medical|health|salary|payroll|tax|passport|license|national id|social security|credit card|bank account|password|passcode|private key)\b/i,
  /\b(?:i am|i'm|i live at|i work at|my name is|date of birth|born on)\b/i,
  /\b(?:home|work|office|billing|shipping)\s+address\b/i,
  /(?:اسمي|أنا\s+أسكن|عنوان\s+(?:منزلي|السكن)|رقم\s+(?:هاتفي|هويتي|جوازي|بطاقتي)|بريدي\s+الإلكتروني|حسابي\s+البنكي|بطاقتي\s+الائتمانية|تشخيصي\s+الطبي|راتبي|بياناتي\s+الشخصية|معلوماتي\s+الشخصية)/i,
];

const SENSITIVE_TOPIC_PATTERNS = [
  /\b(?:medical record|health record|diagnosis|prescription|patient record|therapy session|mental health|hiv|std|pregnancy|abortion|criminal record|arrest record|lawsuit|divorce|salary|payroll|tax return|bank account|bank statement|credit card|loan application|debt collection|social security|passport number|national id|biometric|genetic test)\b/i,
  /(?:سجل\s+طبي|تشخيص|وصفة\s+طبية|سجل\s+المريض|جلسة\s+علاج|صحة\s+نفسية|سجل\s+جنائي|اعتقال|قضية|طلاق|راتب|ضريبة|حساب\s+بنكي|كشف\s+حساب|بطاقة\s+ائتمانية|طلب\s+قرض|تحصيل\s+دين|ضمان\s+اجتماعي|رقم\s+جواز|هوية\s+وطنية|بصمة|اختبار\s+وراثي)/i,
];

const CODE_OR_CONFIG_PATTERNS = [
  /```|~~~/,
  /<\/?[a-z][^>]*>/i,
  /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=/,
  /=>/,
  /\b(?:function|class|import|export|require|return|async|await)\s*[({]/,
  /\b(?:SELECT|INSERT|UPDATE|DELETE|DROP|CREATE|ALTER)\s+/i,
  /\b(?:api[_-]?key|secret|token|password|passwd|pwd)\s*[:=]/i,
  /\.env\b|process\.env|import\.meta/i,
  /\$\{[^}]*\}/,
  /\b[a-zA-Z_][\w.]*\s*\([^)]*\)\s*\{/,
  /\b(?:sudo|npm|pip|git|curl|wget|docker|kubectl)\s+/i,
  /[{}]/,
];

function matchesAny(patterns, value) {
  return patterns.some((pattern) => pattern.test(value));
}

/**
 * Conservative validator for a Tavily candidate query.
 *
 * The query must already pass the shared PUBLIC_SEARCH_QUERY sanitizer, stay
 * within 512 characters, and contain no URL, email/phone-like identifier,
 * token/secret, personal identifier, sensitive topic, or code/config marker.
 * Returns the normalized query, or null when the query must not be dispatched.
 */
export function sanitizeTavilyCandidateQuery(value) {
  const query = sanitizePublicSearchQuery(value);
  if (query === null || query.length > MAX_TAVILY_SEARCH_QUERY_CHARS) return null;

  if (
    matchesAny(URL_PATTERNS, query) ||
    matchesAny(TOKEN_PATTERNS, query) ||
    matchesAny(PERSONAL_IDENTIFIER_PATTERNS, query) ||
    matchesAny(SENSITIVE_TOPIC_PATTERNS, query) ||
    matchesAny(CODE_OR_CONFIG_PATTERNS, query)
  ) {
    return null;
  }

  return query;
}

function candidateError(message) {
  const error = new Error(message);
  error.dispatchState = "not_sent";
  return error;
}

/**
 * Non-executable Tavily candidate adapter.
 *
 * It validates the same input shape as a real search adapter, then always
 * throws before any network work because the account-state, pay-as-you-go and
 * 1,000-credit hard-stop proofs are missing. It never logs the query, never
 * reads the environment, never performs model inference and never falls back.
 */
export function createTavilySearchCandidateAdapter() {
  return Object.freeze({
    async complete({
      apiKey,
      authMode,
      modelId,
      prompt,
      role,
      dataClassification,
      maxOutputTokens,
    }) {
      if (
        authMode !== "api_key" ||
        typeof apiKey !== "string" ||
        apiKey.length < 8 ||
        modelId !== TAVILY_CANDIDATE.modelId ||
        role !== "search" ||
        dataClassification !== TAVILY_CANDIDATE.allowedDataClassification ||
        !Number.isSafeInteger(maxOutputTokens) ||
        maxOutputTokens < 1 ||
        maxOutputTokens > 512
      ) {
        throw candidateError("TAVILY_CANDIDATE_INPUT_OR_POLICY_MISMATCH");
      }

      if (sanitizeTavilyCandidateQuery(prompt) === null) {
        throw candidateError("TAVILY_CANDIDATE_QUERY_REJECTED");
      }

      throw candidateError("TAVILY_CANDIDATE_QUARANTINED_NO_DISPATCH");
    },
  });
}
