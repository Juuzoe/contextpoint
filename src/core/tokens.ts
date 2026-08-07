// Token estimation without a tokenizer dependency. Claude's BPE averages
// ~3.5 chars/token on English prose and ~3.2 on code-heavy text; we lean
// conservative (overestimate slightly) so "saved tokens" claims stay honest.
// This is an estimate for budgeting and stats — never billing.

const CHARS_PER_TOKEN_PROSE = 3.8;
const CHARS_PER_TOKEN_CODE = 3.1;

// Cheap code-ness heuristic: symbol density. Code and paths carry far more
// punctuation per character than prose does.
function looksLikeCode(text: string): boolean {
  if (!text) return false;
  const sample = text.length > 2000 ? text.slice(0, 2000) : text;
  const symbols = sample.match(/[{}()\[\];:=<>\/\\._-]/g)?.length ?? 0;
  return symbols / sample.length > 0.08;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  const ratio = looksLikeCode(text) ? CHARS_PER_TOKEN_CODE : CHARS_PER_TOKEN_PROSE;
  return Math.ceil(text.length / ratio);
}

// "1.2k" / "830" — compact display for the sidebar and notifications.
export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  const k = n / 1000;
  return `${k >= 10 ? Math.round(k) : Math.round(k * 10) / 10}k`;
}
