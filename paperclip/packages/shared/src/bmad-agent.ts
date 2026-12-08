/** BMAD source metadata for the saved role; not a runtime execution receipt. */
export interface AgentBmadInfo {
  version: string;
  supported: boolean;
  role: {
    id: string;
    name: string;
    title: string;
    whenToUse: string;
    agentPath: string;
    persona: string;
  } | null;
  files: string[];
}
