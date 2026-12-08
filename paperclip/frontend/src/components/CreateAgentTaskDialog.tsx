import { useState } from "react";
import type { AgentTaskPriority, AgentTaskSpecV1 } from "@paperclipai/shared";
import { AGENT_TASK_PRIORITIES, DEFAULT_WORKFLOW_TASK_TYPE, emptyAgentTaskSpec } from "@paperclipai/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { WorkflowTaskTypePicker } from "./WorkflowTaskTypePicker";

/** Payload for creating an agent task from the shared create dialog. */
export interface CreateAgentTaskPayload {
  title: string;
  type: string;
  priority: AgentTaskPriority;
  projectId?: string | null;
  workflowDefinitionId?: string | null;
  assigneeAgentId?: string | null;
  jiraKey?: string;
  ownerUserId?: string;
  spec: AgentTaskSpecV1;
}

/**
 * The structured "Create agent task" dialog, shared by the global Tasks screen
 * and the project Tasks tab. When `lockedProjectId` is set (opened from inside a
 * project), the Project field is pre-selected and shown read-only so the task is
 * always scoped to that project.
 */
type ExecutionMode = "workflow" | "agent";

export function CreateAgentTaskDialog({
  projects,
  workflows,
  agents = [],
  pending,
  lockedProjectId,
  onClose,
  onSubmit,
}: {
  projects: Array<{ id: string; name: string }>;
  workflows: Array<{ id: string; name: string; taskType: string }>;
  agents?: Array<{ id: string; name: string; role?: string | null }>;
  pending: boolean;
  lockedProjectId?: string;
  onClose: () => void;
  onSubmit: (payload: CreateAgentTaskPayload) => void;
}) {
  const [title, setTitle] = useState("");
  const [type, setType] = useState<string>(DEFAULT_WORKFLOW_TASK_TYPE);
  const [priority, setPriority] = useState<AgentTaskPriority>("medium");
  const [projectId, setProjectId] = useState(lockedProjectId ?? "");
  // Execution: a task runs EITHER a workflow (multi-agent) OR one assigned agent (XOR).
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("workflow");
  const [workflowDefinitionId, setWorkflowDefinitionId] = useState("");
  const [assigneeAgentId, setAssigneeAgentId] = useState("");
  const [jiraKey, setJiraKey] = useState("");
  const linkedWorkflow = workflows.find(workflow => workflow.id === workflowDefinitionId);
  const effectiveType = linkedWorkflow?.taskType ?? type;
  const isAgentMode = executionMode === "agent";

  const projectLocked = lockedProjectId !== undefined;
  const lockedProjectName = projectLocked
    ? projects.find(project => project.id === lockedProjectId)?.name ?? "This project"
    : null;

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Create agent task</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="task-title">Task title</Label>
            <Input id="task-title" value={title} onChange={event => setTitle(event.target.value)} placeholder="e.g. Implement early loan settlement" />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="task-type">Task type</Label>
              <WorkflowTaskTypePicker id="task-type" value={effectiveType} onChange={setType} existingTypes={workflows.map(workflow => workflow.taskType)} disabled={pending || (!isAgentMode && !!workflowDefinitionId)}
                helpText={!isAgentMode && workflowDefinitionId ? "Task type follows the selected workflow." : undefined} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="task-priority">Priority</Label>
              <NativeSelect id="task-priority" value={priority} onChange={event => setPriority(event.target.value as AgentTaskPriority)}>
                {AGENT_TASK_PRIORITIES.map(value => <option key={value} value={value}>{value}</option>)}
              </NativeSelect>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="task-project">Project</Label>
            {projectLocked ? (
              <Input id="task-project" value={lockedProjectName ?? ""} readOnly disabled />
            ) : (
              <NativeSelect id="task-project" value={projectId} onChange={event => setProjectId(event.target.value)}>
                <option value="">No project</option>
                {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
              </NativeSelect>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="task-exec-mode">Execution</Label>
            <NativeSelect id="task-exec-mode" value={executionMode} onChange={event => setExecutionMode(event.target.value as ExecutionMode)}>
              <option value="workflow">Workflow — multi-agent (long-running)</option>
              <option value="agent">Single agent — direct</option>
            </NativeSelect>
            <p className="text-xs text-muted-foreground">
              {isAgentMode
                ? "One assigned agent runs the task directly (a one-node flow)."
                : "A multi-step agent workflow runs the task."}
            </p>
          </div>
          {isAgentMode ? (
            <div className="space-y-1.5">
              <Label htmlFor="task-agent">Agent</Label>
              <NativeSelect id="task-agent" value={assigneeAgentId} onChange={event => setAssigneeAgentId(event.target.value)}>
                <option value="">Select an agent</option>
                {agents.map(agent => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}{agent.role && agent.role !== "general" ? ` · ${agent.role}` : ""}
                  </option>
                ))}
              </NativeSelect>
              {agents.length === 0 ? <p className="text-xs text-muted-foreground">No agents yet — create one in Agents first.</p> : null}
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="task-workflow">Workflow</Label>
              <NativeSelect id="task-workflow" value={workflowDefinitionId} onChange={event => {
                setType(effectiveType);
                setWorkflowDefinitionId(event.target.value);
              }}>
                <option value="">No workflow</option>
                {workflows.map(workflow => <option key={workflow.id} value={workflow.id}>{workflow.name} · {workflow.taskType}</option>)}
              </NativeSelect>
              {workflows.length === 0 ? <p className="text-xs text-muted-foreground">No workflows yet — declare one in Workflows first.</p> : null}
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="task-jira">Jira issue key (optional)</Label>
            <Input id="task-jira" value={jiraKey} onChange={event => setJiraKey(event.target.value)} placeholder="e.g. LEND-142" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={!title.trim() || pending || (isAgentMode && !assigneeAgentId)}
            onClick={() =>
              onSubmit({
                title: title.trim(),
                type: effectiveType.trim() || DEFAULT_WORKFLOW_TASK_TYPE,
                priority,
                projectId: (projectLocked ? lockedProjectId : projectId) || null,
                workflowDefinitionId: isAgentMode ? null : workflowDefinitionId || null,
                assigneeAgentId: isAgentMode ? assigneeAgentId || null : null,
                jiraKey: jiraKey.trim() || undefined,
                spec: emptyAgentTaskSpec(),
              })
            }
          >
            Create draft
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
