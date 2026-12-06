/* What a failed model call says to the owner. Provider and gateway errors arrive as
   "<status> <json>"; the owner reads one plain sentence, the same in the app and the API. */
const providerMessage = (raw: string) => {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end < start) return "";
  try {
    const body = JSON.parse(raw.slice(start, end + 1));
    const message = typeof body.error === "string" ? body.error : (body.error?.message ?? body.message);
    return typeof message === "string" ? message.replace(/\s+/g, " ").slice(0, 240) : "";
  } catch {
    return "";
  }
};

export function friendlyModelError(raw: string): string | null {
  if (
    !/model (?:call|request) failed|provider.*(?:error|unreachable)|(?:fetch failed|ECONNREFUSED|ENOTFOUND)/i.test(raw)
  )
    return null;
  if (/fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|network error|socket hang up|transport error|couldn.t reach/i.test(raw))
    return "Couldn't reach the model provider; nothing was charged.";
  const detail = providerMessage(raw).replace(/[.!?]+$/, "");
  /* Veltic's gateway refuses a call that doesn't fit a spending limit with 402 and a plain
     sentence; a provider's own 402 is about its billing. */
  if (/\b402\b/.test(raw))
    return detail
      ? `${detail}.`
      : "The model call was refused for payment. Check the spending limit or the provider's billing.";
  if (/\b429\b|rate.limit|quota/i.test(raw)) return "The model provider's usage limit was reached. Try again later.";
  if (/\b40[13]\b|permission|forbidden|authentication/i.test(raw))
    return detail
      ? `The model provider refused the request: ${detail}.`
      : "The model provider refused the request. Check your model access.";
  if (/\b5\d\d\b/.test(raw)) return "The model provider is temporarily unavailable. Try again shortly.";
  return detail
    ? `The model request failed: ${detail}.`
    : "The model request failed. Try again or choose another model.";
}
