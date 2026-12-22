// Anthropic Messages API client. No SDK dependency — Node 18+ fetch is enough.
// Keeps Contextpoint dependency-free and lets us ship the .vsix without bundling.

const ENDPOINT = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";
const DEFAULT_MODEL = "claude-sonnet-5";
const DEFAULT_MAX_TOKENS = 4096;
// Matches the minimum of contextpoint.maxOutputTokens in package.json.
const MIN_MAX_TOKENS = 1024;
// How long the connection may stay silent (no headers, no stream data)
// before we give up. Reset on every chunk, so a long reply that keeps
// streaming is never cut off.
const DEFAULT_IDLE_TIMEOUT_MS = 60_000;

export type ClaudeCallOptions = {
  model?: string;
  maxTokens?: number;
  system?: string;
  // Aborting this cancels the request; the result is a "cancelled" error.
  signal?: AbortSignal;
  // Called with each piece of reply text as it streams in.
  onText?: (text: string) => void;
  idleTimeoutMs?: number;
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
  kind: "no-key" | "auth" | "rate-limit" | "network" | "api" | "empty" | "cancelled";
  message: string;
  // Text that streamed in before the request was cancelled or failed.
  partialText?: string;
  model?: string;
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
  // VS Code passes on whatever is in settings.json, even values the schema rejects.
  const requested = opts.maxTokens;
  const maxTokens = typeof requested === "number" && Number.isSafeInteger(requested) && requested >= MIN_MAX_TOKENS
    ? requested
    : DEFAULT_MAX_TOKENS;
  const body = {
    model,
    max_tokens: maxTokens,
    ...(opts.system ? { system: opts.system } : {}),
    messages: [{ role: "user", content: prompt }],
    stream: true,
  };

  // A stalled proxy or dead connection must not wedge the Send button for
  // minutes — undici's defaults allow exactly that. Abort when nothing has
  // arrived for the idle window; any received chunk restarts it.
  const idleMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const controller = new AbortController();
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const armTimer = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { stalled = true; controller.abort(); }, idleMs);
  };
  const onUserAbort = () => controller.abort();
  if (opts.signal?.aborted) controller.abort();
  opts.signal?.addEventListener("abort", onUserAbort);

  let text = "";
  let replyModel = model;
  const fail = (kind: ClaudeError["kind"], message: string): ClaudeError => ({
    ok: false, kind, message, model: replyModel, ...(text ? { partialText: text } : {}),
  });
  const abortError = (): ClaudeError => stalled
    ? fail("network", `No response from Claude for ${Math.round(idleMs / 1000)}s, so the request was stopped.`)
    : fail("cancelled", "Request cancelled.");

  try {
    armTimer();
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
      if (controller.signal.aborted) return abortError();
      return fail("network", `Network error: ${e?.message ?? String(e)}`);
    }
    armTimer();

    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      let detail = raw;
      try { detail = JSON.parse(raw)?.error?.message ?? raw; } catch { /* keep raw */ }
      if (res.status === 401 || res.status === 403) {
        return fail("auth", `Auth failed (${res.status}): ${detail}`);
      }
      if (res.status === 429) {
        return fail("rate-limit", `Rate limited: ${detail}`);
      }
      return fail("api", `API error ${res.status}: ${detail}`);
    }
    if (!res.body) return fail("network", "Claude sent an empty response.");

    let inputTokens = 0;
    let outputTokens = 0;
    let stopReason: string | undefined;
    let finished = false;
    let streamError: string | undefined;
    // Separate text blocks the way the non-streamed reply used to join them.
    let blockStarted = false;

    const handleEvent = (data: any) => {
      switch (data?.type) {
        case "message_start":
          replyModel = data.message?.model ?? replyModel;
          inputTokens = data.message?.usage?.input_tokens ?? inputTokens;
          outputTokens = data.message?.usage?.output_tokens ?? outputTokens;
          break;
        case "content_block_start":
          blockStarted = data.content_block?.type === "text";
          break;
        case "content_block_delta": {
          const piece = data.delta?.type === "text_delta" ? data.delta.text : undefined;
          if (typeof piece !== "string" || !piece) break;
          const chunk = blockStarted && text ? "\n" + piece : piece;
          blockStarted = false;
          text += chunk;
          opts.onText?.(chunk);
          break;
        }
        case "message_delta":
          stopReason = data.delta?.stop_reason ?? stopReason;
          outputTokens = data.usage?.output_tokens ?? outputTokens;
          if (data.usage?.input_tokens != null) inputTokens = data.usage.input_tokens;
          break;
        case "message_stop":
          finished = true;
          break;
        case "error":
          streamError = data.error?.message ?? "Claude reported an error.";
          break;
      }
    };

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    const drainEvents = () => {
      buf = buf.replace(/\r\n/g, "\n");
      let sep: number;
      while ((sep = buf.indexOf("\n\n")) !== -1) {
        const block = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        const payload = block.split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).replace(/^ /, ""))
          .join("\n");
        if (!payload) continue;
        try { handleEvent(JSON.parse(payload)); } catch { /* skip malformed event */ }
      }
    };

    try {
      while (!finished && !streamError) {
        const { done, value } = await reader.read();
        if (done) break;
        armTimer();
        buf += decoder.decode(value, { stream: true });
        drainEvents();
      }
      buf += decoder.decode();
      buf += "\n\n";
      drainEvents();
    } catch (e: any) {
      if (controller.signal.aborted) return abortError();
      return fail("network", `Connection lost: ${e?.message ?? String(e)}`);
    } finally {
      reader.cancel().catch(() => {});
    }

    if (streamError) return fail("api", `API error: ${streamError}`);
    if (controller.signal.aborted) return abortError();
    if (!finished) return fail("network", "The connection closed before Claude finished the reply.");

    const truncated = stopReason === "max_tokens";
    if (!text) {
      const message = truncated
        ? "Claude's reply was cut off at the output token limit before it returned any text."
        : "Claude returned no text content.";
      return fail("empty", message);
    }

    return { ok: true, text, model: replyModel, inputTokens, outputTokens, truncated };
  } finally {
    if (timer) clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onUserAbort);
  }
}
