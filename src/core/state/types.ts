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
};
