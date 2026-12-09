import { ExecutionCenter } from "@/components/ExecutionCenter";
import { WorkspaceProfileRunDialog } from "@/components/WorkspaceProfileRunDialog";
import { useEffect, useMemo, useState } from "react";
import { AgentTaskAttachments } from "@/components/AgentTaskAttachments";
import { WorkflowTaskTypePicker } from "@/components/WorkflowTaskTypePicker";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, Play, Plus, Trash2 } from "lucide-react";
import type {
  AgentTaskInputRef,
  AgentTaskPriority,
  AgentTaskRun,
  AgentTaskRunStep,
  AgentTaskRunStepStatus,
  AgentTaskRunWithSteps,
  AgentTaskSpecV1,
  AgentTaskStatus,
  AgentTaskTestCase,
  UpdateAgentTaskInput,
  StartAgentTaskRunInput,
} from "@paperclipai/shared";
import { AGENT_TASK_INPUT_KINDS, AGENT_TASK_PRIORITIES, AGENT_TASK_STATUSES, agentTaskRunTerminal } from "@paperclipai/shared";
import { Link, useNavigate, useParams } from "@/lib/router";
import { useCompany } from "@/context/CompanyContext";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { useToastActions } from "@/context/ToastContext";
import { companyProjectsQuery } from "@/lib/company-projects-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/select";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageSkeleton } from "@/components/PageSkeleton";
import { QueryErrorState, useQueryView } from "@/components/QueryView";
import { EmptyState } from "@/components/EmptyState";
import { describeError } from "@/api/errors";
import { agentTasksApi } from "@/api/agent-tasks";
import { agentTaskRunsApi } from "@/api/agent-task-runs";
import { workflowDefinitionsApi } from "@/api/workflow-definitions";
import { agentNodes } from "@/lib/workflow-graph";
import { projectUrl } from "@/lib/utils";
import {
  AGENT_TASK_DELIVERABLES,
  AGENT_TASK_STATUS_LABEL,
  agentTaskEditable,
  agentTaskStatusVariant,
} from "@/lib/agent-task-meta";

interface TaskForm {
  title: string;
  type: string;
  priority: AgentTaskPriority;
  status: AgentTaskStatus;
  jiraKey: string;
  repo: string;
  branch: string;
  ownerUserId: string;
  projectId: string;
  workflowDefinitionId: string;
  spec: AgentTaskSpecV1;
}

export function TaskDetail({ taskId, onClose }: { taskId?: string; onClose?: () => void } = {}) {
  const { id: routeId } = useParams<{ id: string }>();
  const id = taskId ?? routeId;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  const { pushToast } = useToastActions();

  const taskQuery = useQuery({
    queryKey: ["agentTasks", "detail", id],
    queryFn: () => agentTasksApi.get(id!),
    enabled: !!id,
  });
  const taskView = useQueryView(taskQuery);
  const task = taskQuery.data;

  const { data: projects } = useQuery({ ...companyProjectsQuery(selectedCompanyId!, { includeArchived: true }), enabled: !!selectedCompanyId });
  const { data: workflows } = useQuery({
    queryKey: ["workflowDefinitions", "list", selectedCompanyId],
    queryFn: () => workflowDefinitionsApi.list(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });
  // Resolve this task's dependency ids to titles/status for the Dependencies card.
  const { data: siblingTasks } = useQuery({
    queryKey: ["agentTasks", "list", selectedCompanyId, task?.projectId ?? null],
    queryFn: () => agentTasksApi.list(selectedCompanyId!, task?.projectId ? { projectId: task.projectId } : undefined),
    enabled: !!selectedCompanyId && !!task?.dependsOnTaskIds && task.dependsOnTaskIds.length > 0,
  });
  const dependencyTasks = useMemo(
    () => (task?.dependsOnTaskIds ?? []).map(depId => (siblingTasks ?? []).find(sibling => sibling.id === depId) ?? { id: depId, title: depId.slice(0, 8), status: undefined as AgentTaskStatus | undefined }),
    [task?.dependsOnTaskIds, siblingTasks],
  );
  // Blocked for running only while a declared dependency is not yet completed (a
  // failed run also sets status "blocked", but that task is still re-runnable).
  const blockedByDeps = (task?.dependsOnTaskIds?.length ?? 0) > 0 && dependencyTasks.some(dependency => dependency.status !== "completed");

  const [form, setForm] = useState<TaskForm | null>(null);
  const [dirty, setDirty] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [tab, setTab] = useState("overview");
  const [editing, setEditing] = useState(false);

  const parentProject = projects?.find(project => project.id === task?.projectId);
  const parentProjectHref = task?.projectId ? projectUrl(parentProject ?? { id: task.projectId }) : null;
  const taskListHref = parentProjectHref ? `${parentProjectHref}/issues` : "/agent-tasks";

  useEffect(() => {
    if (task && !taskId) setBreadcrumbs([
      ...(parentProjectHref ? [{ label: "Projects", href: "/projects" }, { label: parentProject?.name ?? "Project", href: `${parentProjectHref}/overview` }] : []),
      { label: "Tasks", href: taskListHref },
      { label: task.title },
    ]);
  }, [setBreadcrumbs, task, parentProjectHref, parentProject?.name, taskListHref, taskId]);

  useEffect(() => {
    if (task && !dirty) {
      setForm({
        title: task.title,
        type: task.type,
        priority: task.priority,
        status: task.status,
        jiraKey: task.jiraKey ?? "",
        repo: task.repo ?? "",
        branch: task.branch ?? "",
        ownerUserId: task.ownerUserId ?? "",
        projectId: task.projectId ?? "",
        workflowDefinitionId: task.workflowDefinitionId ?? "",
        spec: structuredClone(task.spec),
      });
    }
  }, [task, dirty]);

  const [baseRevision, setBaseRevision] = useState<number | null>(null);
  useEffect(() => { if (task && !dirty) setBaseRevision(task.revision); }, [task, dirty]);

  const saveMutation = useMutation({
    mutationFn: (payload: UpdateAgentTaskInput) => agentTasksApi.update(id!, payload),
    onSuccess: async () => {
      setDirty(false);
      setEditing(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agentTasks", "detail", id] }),
        queryClient.invalidateQueries({ queryKey: ["agentTasks", "list", selectedCompanyId] }),
      ]);
      pushToast({ title: "Task saved", body: "Changes stored.", tone: "success" });
    },
    onError: error => pushToast({ title: "Save failed", body: describeError(error, { action: "save the task" }).body, tone: "error" }),
  });

  const linkedWorkflow = useMemo(
    () => (workflows ?? []).find(workflow => workflow.id === (form ? form.workflowDefinitionId : task?.workflowDefinitionId)),
    [workflows, form?.workflowDefinitionId, task?.workflowDefinitionId],
  );

  // --- Execution: real runs of this task against its workflow ---
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [showRunWorkspace, setShowRunWorkspace] = useState(false);
  const runsQuery = useQuery({
    queryKey: ["agentTaskRuns", "list", id],
    queryFn: () => agentTaskRunsApi.list(id!),
    enabled: !!id,
  });
  useEffect(() => {
    if (!activeRunId && runsQuery.data && runsQuery.data.length > 0) setActiveRunId(runsQuery.data[0].id);
  }, [activeRunId, runsQuery.data]);
  const activeRunQuery = useQuery({
    queryKey: ["agentTaskRuns", "detail", activeRunId],
    queryFn: () => agentTaskRunsApi.get(activeRunId!),
    enabled: !!activeRunId,
    refetchInterval: query => {
      const status = query.state.data?.status;
      return status === "running" || status === "queued" ? 1500 : false;
    },
  });
  const activeRun = activeRunQuery.data;
  // When the background run finishes, refresh the task so its status badge updates.
  useEffect(() => {
    if (activeRun && agentTaskRunTerminal(activeRun.status)) {
      void queryClient.invalidateQueries({ queryKey: ["agentTasks", "detail", id] });
      void runsQuery.refetch();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRun?.status]);

  const runMutation = useMutation({
    mutationFn: (input: StartAgentTaskRunInput) => agentTaskRunsApi.start(id!, input),
    onSuccess: async run => {
      setShowRunWorkspace(false);
      setActiveRunId(run.id);
      setTab("run");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agentTaskRuns", "list", id] }),
        queryClient.invalidateQueries({ queryKey: ["agentTasks", "detail", id] }),
      ]);
      pushToast({ title: "Run started", body: "Agents are executing the workflow.", tone: "success" });
    },
    onError: error => pushToast({ title: "Could not start run", body: describeError(error, { action: "start the run" }).body, tone: "error" }),
  });

  const refreshRun = async () => {
    await Promise.all([
      activeRunQuery.refetch(),
      queryClient.invalidateQueries({ queryKey: ["agentTaskRuns", "list", id] }),
      queryClient.invalidateQueries({ queryKey: ["agentTasks", "detail", id] }),
      queryClient.invalidateQueries({ queryKey: ["agentTasks", "list"] }),
    ]);
  };
  const approveMutation = useMutation({
    mutationFn: () => agentTaskRunsApi.approve(activeRunId!),
    onSuccess: async () => {
      await refreshRun();
      pushToast({ title: "Approved", body: "The proposed tasks were created in the project.", tone: "success" });
    },
    onError: error => pushToast({ title: "Could not approve", body: describeError(error, { action: "approve the run" }).body, tone: "error" }),
  });
  const rejectMutation = useMutation({
    mutationFn: () => agentTaskRunsApi.reject(activeRunId!),
    onSuccess: async () => {
      await refreshRun();
      pushToast({ title: "Rejected", body: "The proposed tasks were discarded.", tone: "info" });
    },
    onError: error => pushToast({ title: "Could not reject", body: describeError(error, { action: "reject the run" }).body, tone: "error" }),
  });

  if (!id) return <EmptyState placement="upper" message="Task not found." />;
  if (taskQuery.isLoading || taskView.kind === "reconnecting") return <PageSkeleton variant="issues-list" />;
  if (taskView.kind === "error") {
    return <QueryErrorState error={taskView.error} action="load the task" onRetry={taskView.retry} retrying={taskView.isFetching} />;
  }
  if (!task || !form) return <EmptyState placement="upper" message="Task not found." />;

  const editable = agentTaskEditable(task.status);
  const fieldsEditable = editing && editable;
  const effectiveType = linkedWorkflow?.taskType ?? form.type;
  const update = (patch: Partial<TaskForm>) => { setForm(current => (current ? { ...current, ...patch } : current)); setDirty(true); };
  const updateSpec = (patch: Partial<AgentTaskSpecV1>) => {
    setForm(current => current ? { ...current, spec: { ...current.spec, ...patch } } : current);
    setDirty(true);
  };

  function save() {
    if (!form) return;
    const payload: UpdateAgentTaskInput = {
      expectedRevision: baseRevision ?? task?.revision,
      title: form.title.trim(),
      type: effectiveType.trim(),
      priority: form.priority,
      status: form.status,
      jiraKey: form.jiraKey.trim() || null,
      repo: form.repo.trim() || null,
      branch: form.branch.trim() || null,
      ownerUserId: form.ownerUserId.trim() || null,
      projectId: form.projectId || null,
      workflowDefinitionId: form.workflowDefinitionId || null,
      spec: form.spec,
    };
    saveMutation.mutate(payload);
  }

  return (
    <div className="min-w-0 max-w-full space-y-4">
      {showRunWorkspace && task.projectId ? <WorkspaceProfileRunDialog key={task.projectId} taskId={task.id} projectId={task.projectId} companyId={task.companyId} pending={runMutation.isPending} onClose={() => setShowRunWorkspace(false)} onRun={input => runMutation.mutate(input)} /> : null}
      <Button variant="ghost" size="sm" className="w-fit" onClick={() => onClose ? onClose() : navigate(taskListHref)}>
        <ArrowLeft className="mr-1 h-4 w-4" />
        {parentProjectHref ? "Back to project tasks" : "Back to tasks"}
      </Button>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {task.jiraKey ? <span className="text-xs font-medium text-primary">{task.jiraKey}</span> : null}
            <Badge variant={agentTaskStatusVariant(task.status)}>{AGENT_TASK_STATUS_LABEL[task.status]}</Badge>
            <span className="text-xs text-muted-foreground">Spec v{task.version}</span>
          </div>
          <h1 className="mt-1 text-xl font-semibold tracking-tight">{task.title}</h1>
          <p className="text-sm text-muted-foreground">{task.type} · {task.priority} priority</p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            disabled={(!task.workflowDefinitionId && !task.assigneeAgentId) || dirty || uploading || runMutation.isPending}
            title={(!task.workflowDefinitionId && !task.assigneeAgentId) ? "Link a workflow or assign an agent first" : dirty ? "Save changes before running" : undefined}
            onClick={() => task.projectId ? setShowRunWorkspace(true) : runMutation.mutate({})}
          >
            <Play className="mr-1 h-4 w-4" />
            {runMutation.isPending ? "Starting…" : "Run task"}
          </Button>
          {editing ? (
            <>
              <Button variant="outline" disabled={saveMutation.isPending || uploading} onClick={() => {
                setForm({
                  title: task.title, type: task.type, priority: task.priority, status: task.status,
                  jiraKey: task.jiraKey ?? "", repo: task.repo ?? "", branch: task.branch ?? "",
                  ownerUserId: task.ownerUserId ?? "", projectId: task.projectId ?? "",
                  workflowDefinitionId: task.workflowDefinitionId ?? "", spec: structuredClone(task.spec),
                });
                setDirty(false);
                setEditing(false);
              }}>Cancel</Button>
              <Button disabled={!dirty || saveMutation.isPending || uploading} onClick={save}>Save changes</Button>
            </>
          ) : <Button variant="outline" onClick={() => setEditing(true)}>Edit task</Button>}
        </div>
      </div>

      <div className={tab === "run" ? "grid gap-4" : "grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]"}>
        <div className="min-w-0">
          <Tabs value={tab} onValueChange={setTab}>
            <div className="overflow-x-auto"><TabsList variant="line">
              <TabsTrigger value="overview">Overview</TabsTrigger>
              <TabsTrigger value="spec">Specification</TabsTrigger>
              <TabsTrigger value="io">Inputs &amp; Outputs</TabsTrigger>
              <TabsTrigger value="tests">Tests</TabsTrigger>
              <TabsTrigger value="run">Execution</TabsTrigger>
            </TabsList></div>

            <TabsContent value="overview" className="space-y-4 pt-4">
              <Card>
                <CardContent className="space-y-3 py-4">
                  <SpecField label="Objective" value={form.spec.objective} editing={fieldsEditable} onChange={value => updateSpec({ objective: value })} />
                  <SpecField label="Expected behavior" value={form.spec.expect} editing={fieldsEditable} onChange={value => updateSpec({ expect: value })} />
                  <div>
                    <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Workflow flow</div>
                    {linkedWorkflow ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {agentNodes(linkedWorkflow.graph).map((node, index) => (
                          <span key={node.id} className="flex items-center gap-1.5">
                            {index > 0 ? <ChevronRight className="h-3 w-3 text-muted-foreground" /> : null}
                            <Badge variant="outline">{node.role || "Agent"}</Badge>
                          </span>
                        ))}
                        {agentNodes(linkedWorkflow.graph).length === 0 ? <span className="text-sm text-muted-foreground">Workflow has no agent steps.</span> : null}
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground">No workflow linked. Link one in the panel on the right.</p>
                    )}
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="spec" className="space-y-4 pt-4">
              <Card>
                <CardContent className="space-y-3 py-4">
                  <SpecField label="Objective" value={form.spec.objective} editing={fieldsEditable} onChange={value => updateSpec({ objective: value })} />
                  <SpecField label="In scope" value={form.spec.scope} editing={fieldsEditable} onChange={value => updateSpec({ scope: value })} />
                  <SpecField label="Out of scope / restrictions" value={form.spec.exclude} editing={fieldsEditable} onChange={value => updateSpec({ exclude: value })} />
                  <SpecField label="Expected behavior" value={form.spec.expect} editing={fieldsEditable} onChange={value => updateSpec({ expect: value })} />
                  <SpecField label="Acceptance criteria (one per line)" value={form.spec.criteria} editing={fieldsEditable} onChange={value => updateSpec({ criteria: value })} />
                  {fieldsEditable ? <div className="space-y-1.5">
                    <Label>Verification command</Label>
                    <Input value={form.spec.command} onChange={event => updateSpec({ command: event.target.value })} placeholder="e.g. mvn clean verify" />
                  </div> : <ReadOnlyField label="Verification command" value={form.spec.command} />}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="io" className="space-y-4 pt-4">
              <Card>
                <CardContent className="space-y-3 py-4">
                  <div className="flex items-center justify-between">
                    <div className="text-sm font-semibold">Input references</div>
                    {editing && editable ? (
                      <Button size="sm" variant="outline" onClick={() => updateSpec({ inputs: [...form.spec.inputs, { kind: "Knowledge", ref: "" }] })}>
                        <Plus className="mr-1 h-4 w-4" />
                        Add input
                      </Button>
                    ) : null}
                  </div>
                  {editing ? <AgentTaskAttachments companyId={task.companyId} taskId={task.id} inputs={form.spec.inputs} disabled={!editable || saveMutation.isPending} onChange={inputs => updateSpec({ inputs })} onUploadingChange={setUploading} /> : null}
                  {form.spec.inputs.length === 0 ? <p className="text-sm text-muted-foreground">No inputs referenced.</p> : null}
                  {!editing ? form.spec.inputs.map((input, index) => (
                    <div key={`${input.ref}-${index}`} className="flex min-w-0 items-start gap-3 py-1 text-sm">
                      <span className="shrink-0 text-muted-foreground">{input.kind}</span>
                      {input.kind === "Attachment" && input.ref.startsWith("/api/assets/")
                        ? <a href={input.ref} target="_blank" rel="noreferrer" className="min-w-0 truncate text-primary underline underline-offset-2">{input.name || "Attached file"}</a>
                        : <span className="min-w-0 break-all text-foreground">{input.ref}</span>}
                    </div>
                  )) : null}
                  {editing ? form.spec.inputs.map((input, index) => input.kind === "Attachment" && input.ref.startsWith("/api/assets/") ? null : (
                    <div key={index} className="flex items-center gap-2">
                      <NativeSelect
                        className="w-40 shrink-0"
                        aria-label="Input kind"
                        value={input.kind}
                        disabled={!editable}
                        onChange={event => updateInput(form, updateSpec, index, { kind: event.target.value })}
                      >
                        {AGENT_TASK_INPUT_KINDS.map(kind => <option key={kind} value={kind}>{kind}</option>)}
                      </NativeSelect>
                      <Input
                        value={input.ref}
                        disabled={!editable}
                        placeholder="Document ID / URL / path"
                        onChange={event => updateInput(form, updateSpec, index, { ref: event.target.value })}
                      />
                      {editable ? (
                        <Button size="icon-sm" variant="ghost" aria-label="Remove input" onClick={() => updateSpec({ inputs: form.spec.inputs.filter((_, position) => position !== index) })}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      ) : null}
                    </div>
                  )) : null}
                </CardContent>
              </Card>
              <Card>
                <CardContent className="space-y-3 py-4">
                  <div className="text-sm font-semibold">Required deliverables</div>
                  <p className="text-sm text-muted-foreground">Select each output, then describe the content, format and acceptance expectations for the agent.</p>
                  {editing ? <div className="grid gap-2 sm:grid-cols-2">
                    {AGENT_TASK_DELIVERABLES.map(deliverable => (
                      <label key={deliverable} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="accent-primary"
                          disabled={!editable}
                          checked={form.spec.outputs.includes(deliverable)}
                          onChange={event =>
                            updateSpec({
                              outputs: event.target.checked
                                ? [...new Set([...form.spec.outputs, deliverable])]
                                : form.spec.outputs.filter(value => value !== deliverable),
                            })
                          }
                        />
                        {deliverable}
                      </label>
                    ))}
                  </div> : <div className="flex flex-wrap gap-2">
                    {form.spec.outputs.length ? form.spec.outputs.map(output => <Badge key={output} variant="outline">{output}</Badge>) : <span className="text-sm text-muted-foreground">No deliverables selected.</span>}
                  </div>}
                  {form.spec.outputs.map(output => (
                    <div key={output} className="space-y-1.5">
                      <Label htmlFor={`output-${output}`}>{output} — requirements</Label>
                      {editing ? <Textarea id={`output-${output}`} maxLength={4000} disabled={!editable} value={form.spec.outputDescriptions?.[output] ?? ""}
                        placeholder="Describe what to deliver, the format or location, and how it will be accepted."
                        onChange={event => updateSpec({ outputDescriptions: { ...form.spec.outputDescriptions, [output]: event.target.value } })} />
                        : <ReadOnlyField label="Requirements" value={form.spec.outputDescriptions?.[output] ?? ""} />}
                    </div>
                  ))}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="tests" className="space-y-4 pt-4">
              <Card>
                <CardContent className="space-y-3 py-4">
                  <div className="flex items-center justify-between">
                    <div className="text-sm font-semibold">Test cases</div>
                    {editing && editable ? (
                      <Button size="sm" variant="outline" onClick={() => updateSpec({ tests: [...form.spec.tests, { name: "", ac: "", given: "", when: "", then: "", status: "Pending" }] })}>
                        <Plus className="mr-1 h-4 w-4" />
                        Add test case
                      </Button>
                    ) : null}
                  </div>
                  {form.spec.tests.length === 0 ? <p className="text-sm text-muted-foreground">No test cases defined.</p> : null}
                  {form.spec.tests.map((test, index) => (
                    <div key={index} className="space-y-2 rounded-lg border border-border p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-muted-foreground">TC-{String(index + 1).padStart(3, "0")}</span>
                        {editing && editable ? (
                          <Button size="icon-sm" variant="ghost" aria-label="Remove test" onClick={() => updateSpec({ tests: form.spec.tests.filter((_, position) => position !== index) })}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        ) : null}
                      </div>
                      {editing ? <>
                        <div className="grid gap-2 sm:grid-cols-2">
                          <Input value={test.name} disabled={!editable} placeholder="Name" onChange={event => updateTest(form, updateSpec, index, { name: event.target.value })} />
                          <Input value={test.ac} disabled={!editable} placeholder="Acceptance criterion ID" onChange={event => updateTest(form, updateSpec, index, { ac: event.target.value })} />
                        </div>
                        <Textarea value={test.given} disabled={!editable} placeholder="Given" onChange={event => updateTest(form, updateSpec, index, { given: event.target.value })} />
                        <Textarea value={test.when} disabled={!editable} placeholder="When" onChange={event => updateTest(form, updateSpec, index, { when: event.target.value })} />
                        <Textarea value={test.then} disabled={!editable} placeholder="Then" onChange={event => updateTest(form, updateSpec, index, { then: event.target.value })} />
                      </> : <div className="grid gap-2 sm:grid-cols-2">
                        <ReadOnlyField label="Test case" value={test.name} />
                        <ReadOnlyField label="Acceptance criterion" value={test.ac} />
                        <ReadOnlyField label="Given" value={test.given} />
                        <ReadOnlyField label="When" value={test.when} />
                        <ReadOnlyField label="Then" value={test.then} />
                      </div>}
                    </div>
                  ))}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="run" className="space-y-4 pt-4">
              {activeRunQuery.isError ? <QueryErrorState error={activeRunQuery.error} action="load execution evidence" onRetry={() => {void activeRunQuery.refetch();}} retrying={activeRunQuery.isFetching}/> : null}
              <ExecutionCenter run={activeRun ?? null} runs={runsQuery.data ?? []} activeRunId={activeRunId} onSelectRun={setActiveRunId} onRun={() => task.projectId ? setShowRunWorkspace(true) : runMutation.mutate({})} starting={runMutation.isPending} runDisabled={(!task.workflowDefinitionId && !task.assigneeAgentId) || dirty || uploading || blockedByDeps} workflows={(workflows ?? []).map(workflow=>({id:workflow.id,name:workflow.name}))} onChanged={refreshRun}/>

            </TabsContent>
          </Tabs>
        </div>

        {tab !== "run" ? <aside className="space-y-4">
          <Card>
            <CardContent className="space-y-3 py-4">
              <div className="text-sm font-semibold">Links &amp; context</div>
              <div className="space-y-1.5">
                <Label htmlFor="link-project">Project</Label>
                {editing ? <NativeSelect id="link-project" value={form.projectId} disabled={!fieldsEditable || !!task.projectId} onChange={event => update({ projectId: event.target.value })}>
                  <option value="">No project</option>
                  {(projects ?? []).map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                </NativeSelect> : <ReadOnlyValue value={parentProject?.name ?? (form.projectId ? "Loading project…" : "No project")} />}
                {task.projectId ? <p className="text-xs text-muted-foreground">Project is fixed for tasks created in a project.</p> : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="link-workflow">Workflow</Label>
                {editing ? <NativeSelect id="link-workflow" value={form.workflowDefinitionId} disabled={!fieldsEditable} onChange={event => update({ workflowDefinitionId: event.target.value, type: effectiveType })}>
                  <option value="">No workflow</option>
                  {(workflows ?? []).map(workflow => <option key={workflow.id} value={workflow.id}>{workflow.name} · {workflow.taskType}</option>)}
                </NativeSelect> : <ReadOnlyValue value={linkedWorkflow?.name ?? "No workflow"} />}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="meta-type">Task type</Label>
                  {editing ? <WorkflowTaskTypePicker id="meta-type" value={effectiveType} onChange={type => update({ type })} existingTypes={(workflows ?? []).map(workflow => workflow.taskType)} disabled={!fieldsEditable || !!form.workflowDefinitionId}
                    helpText={form.workflowDefinitionId ? "Task type follows the selected workflow." : undefined} />
                    : <ReadOnlyValue value={effectiveType} />}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="meta-priority">Priority</Label>
                  {editing ? <NativeSelect id="meta-priority" value={form.priority} disabled={!fieldsEditable} onChange={event => update({ priority: event.target.value as AgentTaskPriority })}>
                    {AGENT_TASK_PRIORITIES.map(value => <option key={value} value={value}>{value}</option>)}
                  </NativeSelect> : <ReadOnlyValue value={form.priority} />}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="meta-repo">Repository</Label>
                {editing ? <Input id="meta-repo" value={form.repo} disabled={!fieldsEditable} onChange={event => update({ repo: event.target.value })} /> : <ReadOnlyValue value={form.repo} />}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="meta-branch">Base branch</Label>
                {editing ? <Input id="meta-branch" value={form.branch} disabled={!fieldsEditable} onChange={event => update({ branch: event.target.value })} /> : <ReadOnlyValue value={form.branch} />}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="meta-jira">Jira key</Label>
                {editing ? <Input id="meta-jira" value={form.jiraKey} disabled={!fieldsEditable} onChange={event => update({ jiraKey: event.target.value })} /> : <ReadOnlyValue value={form.jiraKey} />}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-2 py-4">
              <div className="text-sm font-semibold">Status</div>
              {editing ? <NativeSelect aria-label="Task status" value={form.status} onChange={event => update({ status: event.target.value as AgentTaskStatus })}>
                {AGENT_TASK_STATUSES.map(status => <option key={status} value={status}>{AGENT_TASK_STATUS_LABEL[status]}</option>)}
              </NativeSelect> : <ReadOnlyValue value={AGENT_TASK_STATUS_LABEL[task.status]} />}
              <p className="text-xs text-muted-foreground">
                {editable ? "Specification is editable while the task is being prepared." : "Specification is locked in this status; change status to edit."}
              </p>
            </CardContent>
          </Card>

          {task.dependsOnTaskIds && task.dependsOnTaskIds.length > 0 ? (
            <Card>
              <CardContent className="space-y-2 py-4">
                <div className="text-sm font-semibold">Depends on</div>
                {blockedByDeps ? (
                  <p className="text-xs text-amber-600 dark:text-amber-500">Blocked — these must be completed before this task can run.</p>
                ) : (
                  <p className="text-xs text-muted-foreground">All dependencies satisfied — this task is runnable.</p>
                )}
                <ul className="space-y-1">
                  {dependencyTasks.map(dependency => (
                    <li key={dependency.id} className="flex items-center gap-2 text-sm">
                      <Link to={`/agent-tasks/${dependency.id}`} className="text-primary underline underline-offset-2">{dependency.title}</Link>
                      {dependency.status ? <Badge variant={dependency.status === "completed" ? "default" : "outline"} className="text-[10px]">{dependency.status}</Badge> : null}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ) : null}
        </aside> : null}
      </div>
    </div>
  );
}

const RUN_STEP_TONE: Record<AgentTaskRunStepStatus, string> = {
  pending: "text-muted-foreground",
  waiting: "text-muted-foreground",
  running: "text-primary",
  completed: "text-primary",
  failed: "text-destructive",
  skipped: "text-muted-foreground",
};

function runStatusVariant(status: string): "default" | "outline" | "secondary" | "destructive" {
  if (status === "completed") return "default";
  if (status === "failed") return "destructive";
  if (status === "running" || status === "queued") return "secondary";
  return "outline";
}

function RunStepRow({ step }: { step: AgentTaskRunStep }) {
  const [open, setOpen] = useState(step.status === "running");
  const dot = step.status === "running" ? "animate-pulse" : "";
  return (
    <div className="rounded-lg border border-border">
      <button
        type="button"
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
        onClick={() => setOpen(value => !value)}
      >
        <span className={`h-2 w-2 shrink-0 rounded-full bg-current ${RUN_STEP_TONE[step.status]} ${dot}`} />
        <span className="text-sm font-medium">{step.role || step.nodeName}</span>
        {step.agentName ? <span className="text-xs text-muted-foreground">· {step.agentName}</span> : null}
        <span className="ml-auto text-xs text-muted-foreground">{step.model ?? ""}</span>
        <Badge variant={runStatusVariant(step.status)}>{step.status}</Badge>
      </button>
      {open ? (
        <div className="space-y-2 border-t border-border px-3 py-2">
          {step.issueId ? (
            <p className="text-xs text-muted-foreground">
              Ran via issue{" "}
              <Link
                to={`/issues/${step.issueId}`}
                className="text-primary underline underline-offset-2"
                onClick={event => event.stopPropagation()}
              >
                {step.issueId.slice(0, 8)}
              </Link>
            </p>
          ) : null}
          {step.spawnedTasks && step.spawnedTasks.length > 0 ? (
            <div className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">
                Created {step.spawnedTasks.length} task{step.spawnedTasks.length > 1 ? "s" : ""}:
              </span>
              <ul className="mt-1 space-y-0.5">
                {step.spawnedTasks.map(spawned => (
                  <li key={spawned.id}>
                    <Link
                      to={`/agent-tasks/${spawned.id}`}
                      className="text-primary underline underline-offset-2"
                      onClick={event => event.stopPropagation()}
                    >
                      {spawned.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : step.proposedTasks && step.proposedTasks.length > 0 ? (
            <div className="rounded-md border border-dashed border-border p-2 text-xs">
              <div className="font-medium text-foreground">
                Proposed {step.proposedTasks.length} task{step.proposedTasks.length > 1 ? "s" : ""} · awaiting your approval
              </div>
              <ul className="mt-1.5 space-y-1.5">
                {step.proposedTasks.map((proposal, index) => (
                  <li key={index} className="rounded bg-muted/40 p-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-foreground">{proposal.title}</span>
                      <Badge variant="outline" className="text-[10px]">{proposal.priority}</Badge>
                      {proposal.key ? <span className="text-[10px] text-muted-foreground">#{proposal.key}</span> : null}
                      {proposal.dependsOn && proposal.dependsOn.length > 0 ? (
                        <span className="text-[10px] text-amber-600 dark:text-amber-500">depends on: {proposal.dependsOn.join(", ")}</span>
                      ) : null}
                    </div>
                    {proposal.objective ? <p className="mt-1 text-muted-foreground"><span className="font-medium text-foreground/80">Objective:</span> {proposal.objective}</p> : null}
                    {proposal.scope ? <p className="mt-0.5 text-muted-foreground"><span className="font-medium text-foreground/80">Scope:</span> {proposal.scope}</p> : null}
                    {proposal.criteria ? <p className="mt-0.5 text-muted-foreground"><span className="font-medium text-foreground/80">Acceptance:</span> {proposal.criteria}</p> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {step.clarifications && step.clarifications.questions.length > 0 ? (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-2 text-xs">
              <div className="font-medium text-amber-700 dark:text-amber-400">Needs your input — the agent is blocked on:</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                {step.clarifications.questions.map((question, index) => <li key={index}>{question}</li>)}
              </ul>
              <p className="mt-1.5 text-muted-foreground">Answer these (e.g. in the task spec) and run again.</p>
            </div>
          ) : null}
          {step.clarifications && step.clarifications.assumptions.length > 0 ? (
            <div className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground/80">Assumptions made:</span>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {step.clarifications.assumptions.map((assumption, index) => <li key={index}>{assumption}</li>)}
              </ul>
            </div>
          ) : null}
          {step.verification ? (
            <div
              className={`rounded-md border p-2 text-xs ${
                step.verification.pass
                  ? "border-emerald-500/40 bg-emerald-500/5"
                  : "border-destructive/40 bg-destructive/5"
              }`}
            >
              <div className="flex items-center gap-2 font-medium">
                <span className={step.verification.pass ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"}>
                  {step.verification.pass ? "Verification passed" : "Verification failed"}
                </span>
                {step.verification.score !== null ? (
                  <Badge variant="outline" className="text-[10px]">score {step.verification.score}/100</Badge>
                ) : null}
              </div>
              {step.verification.feedback ? (
                <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{step.verification.feedback}</p>
              ) : null}
              {step.verification.issues.length > 0 ? (
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                  {step.verification.issues.map((issue, index) => <li key={index}>{issue}</li>)}
                </ul>
              ) : null}
              {!step.verification.pass ? (
                <p className="mt-1.5 text-muted-foreground">This feedback is carried into the next run so the agents can fix it.</p>
              ) : null}
            </div>
          ) : null}
          {step.error ? <p className="text-xs text-destructive whitespace-pre-wrap">{step.error}</p> : null}
          {step.output ? (
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded bg-muted/50 p-2 text-xs leading-relaxed">{step.output}</pre>
          ) : step.status === "running" ? (
            <p className="text-xs text-muted-foreground">Working…</p>
          ) : step.status === "pending" ? (
            <p className="text-xs text-muted-foreground">Waiting for earlier steps.</p>
          ) : (
            <p className="text-xs text-muted-foreground">No output.</p>
          )}
        </div>
      ) : null}
    </div>
  );
}


function SpecField({ label, value, editing, onChange }: { label: string; value: string; editing: boolean; onChange: (value: string) => void }) {
  if (!editing) return <ReadOnlyField label={label} value={value} />;
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Textarea value={value} onChange={event => onChange(event.target.value)} />
    </div>
  );
}

function ReadOnlyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div className="min-h-10 whitespace-pre-wrap break-words rounded-md border border-transparent px-3 py-2 text-sm leading-6 text-foreground">
        {value.trim() ? value : <span className="text-muted-foreground">Not specified</span>}
      </div>
    </div>
  );
}

function ReadOnlyValue({ value }: { value: string }) {
  return <div className="min-h-9 rounded-md px-3 py-2 text-sm text-foreground">{value || <span className="text-muted-foreground">Not specified</span>}</div>;
}

function updateInput(
  form: TaskForm,
  updateSpec: (patch: Partial<AgentTaskSpecV1>) => void,
  index: number,
  patch: Partial<AgentTaskInputRef>,
) {
  updateSpec({ inputs: form.spec.inputs.map((input, position) => (position === index ? { ...input, ...patch } : input)) });
}

function updateTest(
  form: TaskForm,
  updateSpec: (patch: Partial<AgentTaskSpecV1>) => void,
  index: number,
  patch: Partial<AgentTaskTestCase>,
) {
  updateSpec({ tests: form.spec.tests.map((test, position) => (position === index ? { ...test, ...patch } : test)) });
}
