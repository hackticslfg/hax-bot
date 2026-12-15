import type { AgentAppearance } from "./look";

/** The app receives a small receipt on the message. Full package text is only read when reviewing the file. */
export interface PackageAgent {
  name: string;
  handle: string;
  role: string;
  appearance: AgentAppearance;
  skills: string[];
}

/** A request only. Labels and preset URLs come from the server, never from a package author. */
export interface PackageMcp {
  connector?: string;
  url: string;
  label: string;
  why: string;
  agents: string[];
}

export interface PackageCard {
  kind: "agent_package";
  state: "pending" | "installed" | "declined" | "invalid";
  forUserId: string;
  sourceMessageId: string;
  fileId: string;
  version: number;
  digest: string;
  name: string;
  description: string;
  agents: PackageAgent[];
  mcps?: PackageMcp[];
  schedules: Omit<PackageDetails["routines"][number], "prompt">[];
  totals: { skills: number; pages: number; columns: number; tasks: number; routines: number; scripts: number };
  problem?: "archive" | "manifest" | "reference" | "files" | "limit" | "multiple";
  agentIds?: string[];
}

export interface PackageDetails {
  agents: (PackageAgent & { instructions: string })[];
  mcps?: PackageMcp[];
  skills: {
    name: string;
    description: string;
    body: string;
    files: { path: string; size: number; script: boolean }[];
  }[];
  wiki: { title: string; folder: string; body: string }[];
  board?: {
    name: string;
    columns: { name: string; stage: "todo" | "in_progress" | "in_review" | "done" | "canceled" }[];
    tasks: { title: string; description: string; column: string; agent?: string }[];
  };
  routines: { name: string; agent: string; prompt: string; time: string; timezone: string; weekdays: string[] }[];
}
