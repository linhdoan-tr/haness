import { canonicalWorkspaceHash } from "./project-workspace-governance.js";

/** Status/priority changes do not change acceptance scope; specifications and
 * execution bindings do. Keep this separate from the optimistic edit counter. */
export function agentTaskScopeHash(task: {
  title: string; type: string; spec: unknown; projectId: string | null;
  workflowDefinitionId: string | null; assigneeAgentId: string | null;
  repo: string | null; branch: string | null; dependsOnTaskIds?: string[] | null;
}) {
  return canonicalWorkspaceHash({title: task.title, type: task.type, spec: task.spec,
    projectId: task.projectId, workflowDefinitionId: task.workflowDefinitionId,
    assigneeAgentId: task.assigneeAgentId, repo: task.repo, branch: task.branch,
    dependsOnTaskIds: task.dependsOnTaskIds ?? []});
}
