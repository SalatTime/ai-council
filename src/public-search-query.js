const MAX_PUBLIC_SEARCH_QUERY_CHARS = 512;

const SECRET_PATTERNS = [
  /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{30,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|cf_[A-Za-z0-9_-]{20,})\b/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\bBearer\s+[A-Za-z0-9._~-]{8,}\b/i,
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /\b\d{3}-\d{2}-\d{4}\b/,
  /\b(?:\d[ -]?){13,19}\b/,
  /(?:\+\d{1,3}[ .-]?)?\(?\d{2,4}\)?[ .-]\d{3,4}[ .-]\d{3,4}/,
];

const PRIVATE_CONTEXT_PATTERNS = [
  /\b(?:my|our)\s+(?:password|passcode|account|home address|phone number|medical record|bank account|credit card|private key|secret|confidential|internal source code)\b/i,
  /\b(?:private|confidential|proprietary|internal-only)\s+(?:data|document|code|project|customer|account|record)\b/i,
  /\b(?:password|api key|access token|secret key)\s*[:=]/i,
  /(?:كلمة\s*المرور|رمز\s*التحقق|مفتاح\s*api|مفتاح\s*سري|رقم\s*(?:هاتفي|هويتي|بطاقتي)|عنواني\s*(?:المنزلي)?|حسابي\s*البنكي|بطاقتي\s*الائتمانية|ملفي\s*الطبي|جواز\s*سفري|بياناتي\s*الشخصية|معلومات\s*(?:سرية|داخلية))/i,
];

export function sanitizePublicSearchQuery(value) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_PUBLIC_SEARCH_QUERY_CHARS
  ) return null;

  const query = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (
    query.length === 0 ||
    query.length > MAX_PUBLIC_SEARCH_QUERY_CHARS ||
    SECRET_PATTERNS.some((pattern) => pattern.test(query)) ||
    PRIVATE_CONTEXT_PATTERNS.some((pattern) => pattern.test(query))
  ) return null;

  return query;
}
