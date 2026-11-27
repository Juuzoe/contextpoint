// Anthropic Messages API client. No SDK dependency — Node 18+ fetch is enough.
// Keeps Contextpoint dependency-free and lets us ship the .vsix without bundling.

const ENDPOINT = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";
const DEFAULT_MODEL = "claude-sonnet-5";
const DEFAULT_MAX_TOKENS = 4096;

export type ClaudeCallOptions = {
  model?: string;
  maxTokens?: number;
  system?: string;
};

export type ClaudeResult = {
  ok: true;
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  // True when the reply stopped at the max_tokens cap, so `text` is incomplete.
  truncated: boolean;
};

export type ClaudeError = {
  ok: false;
  kind: "no-key" | "auth" | "rate-limit" | "network" | "api" | "empty";
  message: string;
};

export async function callClaude(
  prompt: string,
  apiKey: string | undefined,
  opts: ClaudeCallOptions = {}
): Promise<ClaudeResult | ClaudeError> {
  if (!apiKey) {
    return { ok: false, kind: "no-key", message: "No Anthropic API key set. Run 'Contextpoint: Set API Key'." };
  }

  // A blank setting means "use the default", not an empty model ID.
  const model = opts.model?.trim() || DEFAULT_MODEL;
  const body = {
    model,
    max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
    ...(opts.system ? { system: opts.system } : {}),
    messages: [{ role: "user", content: prompt }],
  };

  // A stalled proxy or dead connection must not wedge the Send button for
  // minutes — undici's defaults allow exactly that. Hard cap the request.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);

  let res: Response;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": API_VERSION,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e: any) {
    const aborted = e?.name === "AbortError";
    return {
      ok: false,
      kind: "network",
      message: aborted ? "Request timed out after 60s." : `Network error: ${e?.message ?? String(e)}`,
    };
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const raw = await res.text().catch(() => "");
    let detail = raw;
    try { detail = JSON.parse(raw)?.error?.message ?? raw; } catch { /* keep raw */ }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, kind: "auth", message: `Auth failed (${res.status}): ${detail}` };
    }
    if (res.status === 429) {
      return { ok: false, kind: "rate-limit", message: `Rate limited: ${detail}` };
    }
    return { ok: false, kind: "api", message: `API error ${res.status}: ${detail}` };
  }

  const data: any = await res.json().catch(() => null);
  const text = Array.isArray(data?.content)
    ? data.content.filter((c: any) => c?.type === "text").map((c: any) => c.text).join("\n")
    : "";

  const truncated = data?.stop_reason === "max_tokens";

  if (!text) {
    const message = truncated
      ? "Claude's reply was cut off at the output token limit before it returned any text."
      : "Claude returned no text content.";
    return { ok: false, kind: "empty", message };
  }

  return {
    ok: true,
    text,
    model: data?.model ?? model,
    inputTokens: data?.usage?.input_tokens ?? 0,
    outputTokens: data?.usage?.output_tokens ?? 0,
    truncated,
  };
}
