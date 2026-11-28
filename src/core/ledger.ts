// Per-project token ledger: how much context Contextpoint shipped and how
// many tokens the compact prompt avoided. Estimates only (see core/tokens.ts);
// nothing here is a billing number.
import * as fs from "fs";
import * as path from "path";

const DIR = ".contextpoint";
const LEDGER_FILE = "ledger.json";

export type Ledger = {
  sends: number;
  // Estimated tokens actually shipped in compiled prompts.
  tokensSent: number;
  // Estimated tokens the compact prompt avoided compared with pasting the
  // same context in full (baseline minus prompt, never negative). Only
  // delivered sends count.
  tokensSaved: number;
  // How tokensSaved is measured. Ledgers without it (or older) added the
  // whole baseline per send, so their tokensSaved is reset on load.
  savingsVersion: number;
};

const SAVINGS_VERSION = 2;

const EMPTY: Ledger = {
  sends: 0,
  tokensSent: 0,
  tokensSaved: 0,
  savingsVersion: SAVINGS_VERSION,
};

function ledgerPath(root: string): string {
  return path.join(root, DIR, LEDGER_FILE);
}

export function loadLedger(root: string): Ledger {
  try {
    const raw = JSON.parse(fs.readFileSync(ledgerPath(root), "utf8"));
    if (!raw || typeof raw !== "object") return { ...EMPTY };
    // A total recorded the old way (whole baselines) is not a justified
    // saving, so it starts again from zero rather than being relabelled.
    const current = Number(raw.savingsVersion) >= SAVINGS_VERSION;
    return {
      sends: Number(raw.sends) || 0,
      tokensSent: Number(raw.tokensSent) || 0,
      tokensSaved: current ? Number(raw.tokensSaved) || 0 : 0,
      savingsVersion: SAVINGS_VERSION,
    };
  } catch {
    return { ...EMPTY };
  }
}

// Atomic tmp+rename, same discipline as saveState.
function writeLedger(root: string, ledger: Ledger): void {
  const dir = path.join(root, DIR);
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const target = ledgerPath(root);
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2));
    fs.renameSync(tmp, target);
  } catch {
    // The ledger is stats, never worth failing a send over.
  }
}

// The saving a send can justify: what the full context would have cost
// minus what the compact prompt actually cost. Zero when the prompt is not
// smaller — the user still paid for every prompt token.
export function savedTokens(baselineTokens: number, promptTokens: number): number {
  return Math.max(0, Math.round(baselineTokens - promptTokens));
}

// Call only after the prompt was delivered.
export function recordSend(root: string, promptTokens: number, savedTokens: number): Ledger {
  const l = loadLedger(root);
  l.sends += 1;
  l.tokensSent += Math.max(0, promptTokens);
  l.tokensSaved += Math.max(0, savedTokens);
  writeLedger(root, l);
  return l;
}
