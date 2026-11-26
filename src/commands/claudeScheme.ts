import { execSync } from "child_process";

// On Windows, vscode.env.openExternal resolves TRUE for an unregistered
// custom scheme — the OS "helpfully" shows a Store picker and reports
// success, so the browser fallback never fires. Check the registry for the
// claude:// protocol handler instead. Cached per process; a registry query
// is ~30ms but there's no reason to repeat it.
let cached: boolean | null = null;

export function claudeSchemeRegistered(): boolean {
  if (process.platform !== "win32") return true; // macOS/Linux report honestly
  if (cached !== null) return cached;
  try {
    const out = execSync("reg query HKCR\\claude /ve", {
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 2000,
      windowsHide: true,
    }).toString();
    cached = out.toLowerCase().includes("url protocol") || out.includes("claude");
  } catch {
    cached = false;
  }
  return cached;
}

// Test hook.
export function resetSchemeCache(): void {
  cached = null;
}
