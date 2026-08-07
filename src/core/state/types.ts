export type CheckpointState = {
  version: number;
  taskId: string;
  taskGoal: string;
  status: "active" | "paused" | "done";
  createdAt: string;
  updatedAt: string;
  branch?: string;
  lastCommit?: string;
  autoDetected?: boolean;
  constraints: string[];
  nonGoals: string[];
  notes: string[];
  failedAttempts: string[];
  importantFiles: string[];
  checkpoints: SavedCheckpoint[];
};

export type SavedCheckpoint = {
  id: string;
  createdAt: string;
  branch?: string;
  commit?: string;
  changedFiles: string[];
  summary: string;
  // true when recorded automatically from a git commit rather than typed.
  autoDetected?: boolean;
};

export type GitContext = {
  branch: string | null;
  commit: string | null;
  changedFiles: string[];
  diffStat: string;
};

export type CompileResult = {
  prompt: string;
  beforeLines: number;
  afterLines: number;
  reductionPercent: number;
  includedSections: string[];
  // Honest token accounting (estimates — see core/tokens.ts).
  promptTokens: number;
  // What re-explaining the same context by hand would have cost.
  baselineTokens: number;
};
