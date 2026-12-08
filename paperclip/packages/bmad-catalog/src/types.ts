/** The 10 canonical BMAD-METHOD (v4) agent role ids, in presentation order. */
export const BMAD_ROLE_IDS = [
  "analyst",
  "pm",
  "architect",
  "po",
  "sm",
  "dev",
  "qa",
  "ux-expert",
  "bmad-orchestrator",
  "bmad-master",
] as const;

export type BmadRoleId = (typeof BMAD_ROLE_IDS)[number];

/** One BMAD agent: identity metadata plus its full persona markdown. */
export interface BmadRole {
  /** Stable role id, e.g. "dev". Also the value stored on agents.role. */
  id: string;
  /** Persona name, e.g. "James". */
  name: string;
  /** Human title, e.g. "Full Stack Developer". */
  title: string;
  /** Emoji icon from the agent definition. */
  icon: string;
  /** Short "when to use" guidance. */
  whenToUse: string;
  /** Workspace-relative path the persona file is materialized at. */
  agentPath: string;
  /** The complete agent definition markdown (persona + commands + dependencies). */
  persona: string;
}

/** A vendored BMAD file keyed by the workspace-relative path to write it to. */
export interface BmadFile {
  /** e.g. ".bmad-core/tasks/create-doc.md". */
  path: string;
  content: string;
}

export interface BmadManifest {
  schema: number;
  source: string;
  bmadVersion: string;
  packageVersion: string;
  roleOrder: string[];
  roles: BmadRole[];
  files: BmadFile[];
}
