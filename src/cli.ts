#!/usr/bin/env node
import { initState, loadState, saveState, getGitContext, compile } from "./index";

const [,, cmd, ...args] = process.argv;
const root = process.cwd();

function requireState() {
  const s = loadState(root);
  if (!s) { console.error("No checkpoint found. Run: contextpoint init \"your task\""); process.exit(1); }
  return s;
}

switch (cmd) {
  case "init": {
    const goal = args.join(" ");
    if (!goal) { console.error("Usage: contextpoint init \"your task goal\""); process.exit(1); }
    const s = initState(root, goal);
    console.log(`✓ Contextpoint started: ${s.taskGoal}`);
    break;
  }

  case "constraint": {
    const s = requireState();
    const text = args.join(" ");
    s.constraints.push(text);
    saveState(root, s);
    console.log(`✓ Constraint added: ${text}`);
    break;
  }

  case "nongoal": {
    const s = requireState();
    const text = args.join(" ");
    s.nonGoals.push(text);
    saveState(root, s);
    console.log(`✓ Non-goal added: ${text}`);
    break;
  }

  case "note": {
    const s = requireState();
    const text = args.join(" ");
    s.notes.push(text);
    saveState(root, s);
    console.log(`✓ Note added: ${text}`);
    break;
  }

  case "failed": {
    const s = requireState();
    const text = args.join(" ");
    s.failedAttempts.push(text);
    saveState(root, s);
    console.log(`✓ Failed attempt recorded: ${text}`);
    break;
  }

  case "checkpoint": {
    const s = requireState();
    const git = getGitContext(root);
    s.checkpoints.push({
      id: `cp_${Date.now()}`,
      createdAt: new Date().toISOString(),
      branch: git.branch ?? undefined,
      commit: git.commit ?? undefined,
      changedFiles: git.changedFiles,
      summary: args.join(" ") || "checkpoint",
    });
    saveState(root, s);
    console.log(`✓ Snapshot saved on ${git.branch} @ ${git.commit}`);
    break;
  }

  case "compile": {
    const s = requireState();
    const git = getGitContext(root);
    const result = compile(s, git);
    console.log("\n" + result.prompt + "\n");
    console.log("─".repeat(40));
    console.log(`Before: ~${result.beforeLines} lines`);
    console.log(`After:  ${result.afterLines} lines`);
    console.log(`Reduced: ${result.reductionPercent}% smaller`);
    break;
  }

  case "status": {
    const s = requireState();
    const git = getGitContext(root);
    console.log(`Task:        ${s.taskGoal}`);
    console.log(`Branch:      ${git.branch ?? "unknown"}`);
    console.log(`Commit:      ${git.commit ?? "unknown"}`);
    console.log(`Constraints: ${s.constraints.length}`);
    console.log(`Changed:     ${git.changedFiles.length} files`);
    console.log(`Snapshots: ${s.checkpoints.length}`);
    break;
  }

  default:
    console.log("contextpoint <command>\n");
    console.log("  init \"task\"     start tracking a task");
    console.log("  constraint      add a constraint");
    console.log("  nongoal         add a non-goal");
    console.log("  note            add a note");
    console.log("  failed          record a failed attempt");
    console.log("  checkpoint      save current state");
    console.log("  compile         generate context prompt");
    console.log("  status          show current state");
}
