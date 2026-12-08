import { useEffect, useMemo, useState } from "react";
import { WorkflowImportDialog } from "@/components/WorkflowImportDialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Check, ChevronRight, Copy, Plus, Trash2, Workflow as WorkflowIcon } from "lucide-react";
import { DEFAULT_WORKFLOW_TASK_TYPE, WORKFLOW_AGENT_ROLES, WORKFLOW_DEFINITION_STATUSES, type WorkflowDefinitionStatus } from "@paperclipai/shared";
import { WorkflowTaskTypePicker } from "@/components/WorkflowTaskTypePicker";
import { useNavigate } from "@/lib/router";
import { useCompany } from "@/context/CompanyContext";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { useToastActions } from "@/context/ToastContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/EmptyState";
import { PageSkeleton } from "@/components/PageSkeleton";
import { QueryErrorState, useQueryView } from "@/components/QueryView";
import { describeError } from "@/api/errors";
import { type WorkflowDefinition, workflowDefinitionsApi } from "@/api/workflow-definitions";
import {
  agentNodes,
  type DeclarationStep,
  defaultStepName,
  hasApproval,
  isDefaultStepName,
  linearGraph,
} from "@/lib/workflow-graph";

interface TemplatePreset {
  name: string;
  taskType: string;
  description: string;
  steps: DeclarationStep[];
  approval: boolean;
}

const TEMPLATE_PRESETS: TemplatePreset[] = [
  {
    name: "Standard Software Development",
    taskType: "Feature Development",
    description: "End-to-end delivery with business analysis, implementation, QA and approval.",
    steps: [
      { role: "BA", name: "Business Analysis" },
      { role: "Architect", name: "Technical Design" },
      { role: "DEV", name: "Implementation" },
      { role: "QA", name: "Quality Assurance" },
      { role: "Reviewer", name: "Code Review" },
    ],
    approval: true,
  },
  {
    name: "Quick Bug Fix",
    taskType: "Bug Fix",
    description: "Root cause analysis, targeted fix and regression verification.",
    steps: [
      { role: "DEV", name: "Root Cause Analysis" },
      { role: "DEV", name: "Implement Fix" },
      { role: "QA", name: "Regression Test" },
    ],
    approval: true,
  },
  {
    name: "Security Vulnerability Fix",
    taskType: "Security Fix",
    description: "Assess a finding, implement a fix, verify and approve.",
    steps: [
      { role: "Security", name: "Security Analysis" },
      { role: "DEV", name: "Implement Fix" },
      { role: "QA", name: "Security Verification" },
    ],
    approval: true,
  },
];

function statusVariant(status: WorkflowDefinitionStatus): "default" | "secondary" | "outline" {
  if (status === "published") return "default";
  if (status === "draft") return "secondary";
  return "outline";
}

export function Workflows() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  const { pushToast } = useToastActions();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState("library");
  const [importOpen, setImportOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<WorkflowDefinitionStatus | "all">("all");
  const [declareTarget, setDeclareTarget] = useState<WorkflowDefinition | "new" | null>(null);

  useEffect(() => {
    setBreadcrumbs([{ label: "Workflows" }]);
  }, [setBreadcrumbs]);

  const listQuery = useQuery({
    queryKey: ["workflowDefinitions", "list", selectedCompanyId],
    queryFn: () => workflowDefinitionsApi.list(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });
  const listView = useQueryView(listQuery);
  const workflows = listQuery.data ?? [];

  const createMutation = useMutation({
    mutationFn: (payload: Parameters<typeof workflowDefinitionsApi.create>[1]) =>
      workflowDefinitionsApi.create(selectedCompanyId!, payload),
    onSuccess: async workflow => {
      await queryClient.invalidateQueries({ queryKey: ["workflowDefinitions", "list", selectedCompanyId] });
      setDeclareTarget(null);
      pushToast({ title: "Workflow declared", body: `${workflow.name} created as a draft.`, tone: "success" });
      navigate(`/workflows/${workflow.id}`);
    },
    onError: error => {
      pushToast({ title: "Create failed", body: describeError(error, { action: "create the workflow" }).body, tone: "error" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Parameters<typeof workflowDefinitionsApi.update>[1] }) =>
      workflowDefinitionsApi.update(id, data),
    onSuccess: async workflow => {
      await queryClient.invalidateQueries({ queryKey: ["workflowDefinitions", "list", selectedCompanyId] });
      await queryClient.invalidateQueries({ queryKey: ["agentTasks"], predicate: query =>
        (query.queryKey[1] === "list" && query.queryKey[2] === selectedCompanyId)
        || (query.state.data as { workflowDefinitionId?: string } | undefined)?.workflowDefinitionId === workflow.id,
      });
      setDeclareTarget(null);
      pushToast({ title: "Workflow updated", body: "The declaration flow was saved.", tone: "success" });
    },
    onError: error => {
      pushToast({ title: "Update failed", body: describeError(error, { action: "update the workflow" }).body, tone: "error" });
    },
  });

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return workflows.filter(workflow => {
      if (statusFilter !== "all" && workflow.status !== statusFilter) return false;
      if (!term) return true;
      return `${workflow.name} ${workflow.taskType}`.toLowerCase().includes(term);
    });
  }, [workflows, search, statusFilter]);

  if (!selectedCompanyId) {
    return <EmptyState placement="upper" icon={WorkflowIcon} message="Select an organization to view workflows." />;
  }
  if (listQuery.isLoading || listView.kind === "reconnecting") {
    return <PageSkeleton variant="issues-list" />;
  }

  return (
    <div className="min-w-0 max-w-full space-y-6">
      {importOpen && <WorkflowImportDialog key={selectedCompanyId} companyId={selectedCompanyId} existing={workflows} onClose={() => setImportOpen(false)}/>}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Workflow Management</h1>
          <p className="text-sm text-muted-foreground">
            Declare, govern and reuse agent execution workflows across your organization.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={() => setImportOpen(true)}>Import workflows</Button>
          <Button variant="outline" onClick={() => setDeclareTarget("new")}>
            <Plus className="mr-1 h-4 w-4" />
            Declare workflow
          </Button>
          <Button onClick={() => setDeclareTarget("new")}>
            <Plus className="mr-1 h-4 w-4" />
            Create workflow
          </Button>
        </div>
      </div>

      {listView.kind === "error" ? (
        <QueryErrorState error={listView.error} action="load workflows" onRetry={listView.retry} retrying={listView.isFetching} />
      ) : null}

      <div className="grid gap-3 sm:grid-cols-4">
        <SummaryTile label="Total workflows" value={workflows.length} />
        <SummaryTile label="Published" value={workflows.filter(w => w.status === "published").length} />
        <SummaryTile label="Drafts" value={workflows.filter(w => w.status === "draft").length} />
        <SummaryTile label="Archived" value={workflows.filter(w => w.status === "archived").length} />
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList variant="line">
          <TabsTrigger value="library">Library</TabsTrigger>
          <TabsTrigger value="declarations">Declarations</TabsTrigger>
          <TabsTrigger value="templates">Templates</TabsTrigger>
        </TabsList>

        <TabsContent value="library" className="space-y-4 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="max-w-xs"
              placeholder="Search workflows, task types…"
              value={search}
              onChange={event => setSearch(event.target.value)}
            />
            <NativeSelect
              className="w-40"
              value={statusFilter}
              onChange={event => setStatusFilter(event.target.value as WorkflowDefinitionStatus | "all")}
              aria-label="Filter by status"
            >
              <option value="all">All statuses</option>
              {WORKFLOW_DEFINITION_STATUSES.map(status => (
                <option key={status} value={status}>
                  {status.charAt(0).toUpperCase() + status.slice(1)}
                </option>
              ))}
            </NativeSelect>
          </div>
          {filtered.length === 0 ? (
            <EmptyState placement="upper" message="No workflows match this view." action="Declare workflow" onAction={() => setDeclareTarget("new")} />
          ) : (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {filtered.map(workflow => (
                <WorkflowCard key={workflow.id} workflow={workflow} onOpen={() => navigate(`/workflows/${workflow.id}`)} />
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="declarations" className="space-y-4 pt-4">
          <p className="text-sm text-muted-foreground">
            Declare, per task, which agents are involved (BA, DEV, QA…) and the flow that marks the task done.
          </p>
          {workflows.length === 0 ? (
            <EmptyState placement="upper" message="No workflows declared yet." action="Declare workflow" onAction={() => setDeclareTarget("new")} />
          ) : (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {workflows.map(workflow => (
                <DeclarationCard
                  key={workflow.id}
                  workflow={workflow}
                  onOpen={() => navigate(`/workflows/${workflow.id}`)}
                  onEdit={workflow.status === "draft" ? () => setDeclareTarget(workflow) : undefined}
                />
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="templates" className="space-y-4 pt-4">
          <p className="text-sm text-muted-foreground">Start from a reusable SDLC pattern and customize it for your team.</p>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {TEMPLATE_PRESETS.map(preset => (
              <Card key={preset.name} className="justify-between">
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <span className="grid h-10 w-10 place-items-center rounded-lg bg-muted text-primary">
                      <Copy className="h-5 w-5" />
                    </span>
                    <Badge variant="secondary">{preset.taskType}</Badge>
                  </div>
                  <CardTitle className="mt-3">{preset.name}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  <p className="min-h-10 text-sm text-muted-foreground">{preset.description}</p>
                  <FlowChips roles={preset.steps.map(step => step.role)} approval={preset.approval} />
                </CardContent>
                <CardFooter className="justify-between">
                  <span className="text-xs text-muted-foreground">{preset.steps.length + (preset.approval ? 1 : 0) + 2} nodes</span>
                  <Button
                    size="sm"
                    disabled={createMutation.isPending}
                    onClick={() =>
                      createMutation.mutate({
                        name: preset.name,
                        taskType: preset.taskType,
                        description: preset.description,
                        graph: linearGraph(preset.steps, preset.approval),
                      })
                    }
                  >
                    <Plus className="mr-1 h-4 w-4" />
                    Use template
                  </Button>
                </CardFooter>
              </Card>
            ))}
          </div>
        </TabsContent>
      </Tabs>

      <DeclareDialog
        existingTaskTypes={workflows.map(workflow => workflow.taskType)}
        target={declareTarget}
        pending={createMutation.isPending || updateMutation.isPending}
        onClose={() => setDeclareTarget(null)}
        onSubmit={(payload, target) => {
          if (target === "new") {
            createMutation.mutate(payload);
          } else {
            updateMutation.mutate({ id: target.id, data: payload });
          }
        }}
      />
    </div>
  );
}

function SummaryTile({ label, value }: { label: string; value: number }) {
  return (
    <Card>
      <CardContent className="py-2">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="text-2xl font-semibold">{value}</div>
      </CardContent>
    </Card>
  );
}

function FlowChips({ roles, approval }: { roles: string[]; approval: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {roles.length === 0 ? <span className="text-xs text-muted-foreground">No agents declared</span> : null}
      {roles.map((role, index) => (
        <span key={`${role}-${index}`} className="flex items-center gap-1.5">
          {index > 0 ? <ChevronRight className="h-3 w-3 text-muted-foreground" /> : null}
          <Badge variant="outline">{role || "Agent"}</Badge>
        </span>
      ))}
      {approval ? (
        <span className="flex items-center gap-1.5">
          <ChevronRight className="h-3 w-3 text-muted-foreground" />
          <Badge variant="secondary">Approval</Badge>
        </span>
      ) : null}
      <span className="flex items-center gap-1.5">
        <ChevronRight className="h-3 w-3 text-muted-foreground" />
        <Badge variant="default" className="gap-1">
          <Check className="h-3 w-3" />
          Done
        </Badge>
      </span>
    </div>
  );
}

function WorkflowCard({ workflow, onOpen }: { workflow: WorkflowDefinition; onOpen: () => void }) {
  const roles = agentNodes(workflow.graph).map(node => node.role || "Agent");
  return (
    <Card interactive onClick={onOpen} className="justify-between">
      <CardHeader>
        <div className="flex items-center justify-between">
          <span className="grid h-10 w-10 place-items-center rounded-lg bg-muted text-primary">
            <WorkflowIcon className="h-5 w-5" />
          </span>
          <Badge variant={statusVariant(workflow.status)}>{workflow.status}</Badge>
        </div>
        <div className="mt-2 text-xs text-muted-foreground">
          v{workflow.version}
        </div>
        <CardTitle>{workflow.name}</CardTitle>
        <Badge variant="outline" className="mt-1 w-fit">{workflow.taskType}</Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        {workflow.description ? <p className="min-h-10 text-sm text-muted-foreground">{workflow.description}</p> : null}
        <FlowChips roles={roles} approval={hasApproval(workflow.graph)} />
      </CardContent>
      <CardFooter className="justify-between">
        <span className="text-xs text-muted-foreground">{workflow.graph.nodes.length} nodes</span>
        <Button size="sm" variant="ghost" onClick={event => { event.stopPropagation(); onOpen(); }}>
          Open designer
          <ChevronRight className="ml-1 h-4 w-4" />
        </Button>
      </CardFooter>
    </Card>
  );
}

function DeclarationCard({
  workflow,
  onOpen,
  onEdit,
}: {
  workflow: WorkflowDefinition;
  onOpen: () => void;
  onEdit?: () => void;
}) {
  const roles = agentNodes(workflow.graph);
  return (
    <Card className="justify-between">
      <CardHeader>
        <div className="flex items-center justify-between">
          <Badge variant={statusVariant(workflow.status)}>{workflow.status}</Badge>
          <span className="text-xs text-muted-foreground">v{workflow.version}</span>
        </div>
        <CardTitle className="mt-2">{workflow.name}</CardTitle>
        <Badge variant="outline" className="mt-1 w-fit">{workflow.taskType}</Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Agents · execution flow</div>
        <FlowChips roles={roles.map(node => node.role || "Agent")} approval={hasApproval(workflow.graph)} />
      </CardContent>
      <CardFooter className="justify-between gap-2">
        {onEdit ? (
          <Button size="sm" variant="outline" onClick={onEdit}>Edit flow</Button>
        ) : (
          <span className="text-xs text-muted-foreground">Published · edit via a draft</span>
        )}
        <Button size="sm" onClick={onOpen}>
          Open designer
          <ChevronRight className="ml-1 h-4 w-4" />
        </Button>
      </CardFooter>
    </Card>
  );
}

interface DeclareSubmit {
  name: string;
  taskType: string;
  description: string;
  graph: ReturnType<typeof linearGraph>;
}

function DeclareDialog({
  existingTaskTypes,
  target,
  pending,
  onClose,
  onSubmit,
}: {
  existingTaskTypes: readonly string[];
  target: WorkflowDefinition | "new" | null;
  pending: boolean;
  onClose: () => void;
  onSubmit: (payload: DeclareSubmit, target: WorkflowDefinition | "new") => void;
}) {
  const editing = target && target !== "new" ? target : null;
  const [name, setName] = useState("");
  const [taskType, setTaskType] = useState<string>(DEFAULT_WORKFLOW_TASK_TYPE);
  const [description, setDescription] = useState("");
  const [steps, setSteps] = useState<DeclarationStep[]>([]);
  const [approval, setApproval] = useState(true);

  useEffect(() => {
    if (!target) return;
    if (editing) {
      setName(editing.name);
      setTaskType(editing.taskType);
      setDescription(editing.description ?? "");
      const existing = agentNodes(editing.graph).map(node => ({ role: WORKFLOW_AGENT_ROLES.includes(node.role as never) ? node.role : "DEV", name: node.name }));
      setSteps(existing.length ? existing : [{ role: "DEV", name: defaultStepName("DEV") }]);
      setApproval(hasApproval(editing.graph));
    } else {
      setName("");
      setTaskType(DEFAULT_WORKFLOW_TASK_TYPE);
      setDescription("");
      setSteps([
        { role: "BA", name: defaultStepName("BA") },
        { role: "DEV", name: defaultStepName("DEV") },
        { role: "QA", name: defaultStepName("QA") },
      ]);
      setApproval(true);
    }
  }, [target, editing]);

  if (!target) return null;

  const setRole = (index: number, role: string) => {
    setSteps(current =>
      current.map((step, position) =>
        position === index
          ? { role, name: !step.name || isDefaultStepName(step.name) ? defaultStepName(role) : step.name }
          : step,
      ),
    );
  };
  const move = (index: number, delta: number) => {
    setSteps(current => {
      const next = [...current];
      const target = index + delta;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  };

  const canSubmit = name.trim().length > 0 && steps.length > 0;

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit workflow declaration" : "Declare workflow"}</DialogTitle>
          <DialogDescription>
            Pick an agent role for each step. The task is done after the last step and any required approval.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="wf-name">Workflow name</Label>
            <Input id="wf-name" value={name} onChange={event => setName(event.target.value)} placeholder="e.g. Standard Feature Delivery" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="wf-type">Task type</Label>
            <WorkflowTaskTypePicker id="wf-type" value={taskType} onChange={setTaskType} existingTypes={existingTaskTypes} disabled={pending} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="wf-desc">Description</Label>
            <Textarea id="wf-desc" value={description} onChange={event => setDescription(event.target.value)} placeholder="What does completing this task deliver?" />
          </div>

          <div className="space-y-2">
            <Label>Agents in this task · execution order</Label>
            <div className="space-y-2">
              {steps.map((step, index) => (
                <div key={index} className="flex items-center gap-2">
                  <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-muted-foreground">{index + 1}</span>
                  <NativeSelect className="w-36 shrink-0" value={step.role} aria-label="Agent role" onChange={event => setRole(index, event.target.value)}>
                    {WORKFLOW_AGENT_ROLES.map(role => <option key={role} value={role}>{role}</option>)}
                  </NativeSelect>
                  <Input
                    value={step.name}
                    placeholder="Step name"
                    onChange={event => setSteps(current => current.map((item, position) => (position === index ? { ...item, name: event.target.value } : item)))}
                  />
                  <Button type="button" size="icon-sm" variant="ghost" disabled={index === 0} onClick={() => move(index, -1)} aria-label="Move up">
                    <ArrowUp className="h-4 w-4" />
                  </Button>
                  <Button type="button" size="icon-sm" variant="ghost" disabled={index === steps.length - 1} onClick={() => move(index, 1)} aria-label="Move down">
                    <ArrowDown className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    onClick={() => setSteps(current => (current.length <= 1 ? current : current.filter((_, position) => position !== index)))}
                    aria-label="Remove step"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => setSteps(current => [...current, { role: "DEV", name: defaultStepName("DEV") }])}>
              <Plus className="mr-1 h-4 w-4" />
              Add agent step
            </Button>
          </div>

          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={approval} onChange={event => setApproval(event.target.checked)} className="accent-primary" />
            Require human approval before the task is marked done
          </label>
          <p className="text-xs text-muted-foreground">
            Start and Done (End) nodes are added automatically; steps run top-to-bottom.
            {editing ? " Saving rebuilds this draft's flow and replaces its designer layout." : " This creates an editable draft you can refine in the designer."}
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={!canSubmit || pending}
            onClick={() =>
              onSubmit(
                { name: name.trim(), taskType: taskType.trim() || DEFAULT_WORKFLOW_TASK_TYPE, description: description.trim(), graph: linearGraph(steps, approval) },
                editing ?? "new",
              )
            }
          >
            {editing ? "Save flow" : "Create draft"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
