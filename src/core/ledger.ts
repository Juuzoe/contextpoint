// Per-project token ledger: how much context Contextpoint shipped and how
// much re-explaining it saved. Estimates only (see core/tokens.ts) — but
// calibrated against real API usage whenever the API path reports it.
import * as fs from "fs";
import * as path from "path";

const DIR = ".contextpoint";
const LEDGER_FILE = "ledger.json";

export type Ledger = {
  sends: number;
  // Estimated tokens actually shipped in compiled prompts.
  tokensSent: number;
  // Estimated tokens the user did NOT have to re-paste/re-type: the state
  // content that would otherwise be re-explained on every fresh session.
  tokensSaved: number;
  // Running ratio of real/estimated from API responses; 1.0 until observed.
  calibration: number;
};

const EMPTY: Ledger = { sends: 0, tokensSent: 0, tokensSaved: 0, calibration: 1 };

function ledgerPath(root: string): string {
  return path.join(root, DIR, LEDGER_FILE);
}

export function loadLedger(root: string): Ledger {
  try {
    const raw = JSON.parse(fs.readFileSync(ledgerPath(root), "utf8"));
    if (!raw || typeof raw !== "object") return { ...EMPTY };
    return {
      sends: Number(raw.sends) || 0,
      tokensSent: Number(raw.tokensSent) || 0,
      tokensSaved: Number(raw.tokensSaved) || 0,
      calibration: Number(raw.calibration) > 0 ? Number(raw.calibration) : 1,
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

export function recordSend(root: string, promptTokens: number, savedTokens: number): Ledger {
  const l = loadLedger(root);
  l.sends += 1;
  l.tokensSent += Math.max(0, promptTokens);
  l.tokensSaved += Math.max(0, savedTokens);
  writeLedger(root, l);
  return l;
}

// Feed a real observation (estimated vs actual input tokens) to tighten
// future estimates. Exponential moving average, clamped to a sane band.
export function recordCalibration(root: string, estimated: number, actual: number): void {
  if (estimated <= 0 || actual <= 0) return;
  const l = loadLedger(root);
  const ratio = actual / estimated;
  const clamped = Math.min(2, Math.max(0.5, ratio));
  l.calibration = l.calibration * 0.7 + clamped * 0.3;
  writeLedger(root, l);
}
