import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  CircleAlert,
  Clock,
  Link2,
  Plus,
  ShieldCheck,
  Trash2,
  Workflow as WorkflowIcon,
} from "lucide-react";
import type { WorkflowGraph, WorkflowNode, WorkflowNodeType } from "@paperclipai/shared";
import { WORKFLOW_AGENT_ROLES, WORKFLOW_RUNTIMES } from "@paperclipai/shared";
import { useNavigate, useParams } from "@/lib/router";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { useToastActions } from "@/context/ToastContext";
import { useCompany } from "@/context/CompanyContext";
import { agentsApi } from "@/api/agents";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/select";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PageSkeleton } from "@/components/PageSkeleton";
import { QueryErrorState, useQueryView } from "@/components/QueryView";
import { EmptyState } from "@/components/EmptyState";
import { describeError } from "@/api/errors";
import { type WorkflowDefinitionVersion, workflowDefinitionsApi } from "@/api/workflow-definitions";
import {
  createEdge,
  createNode,
  type GraphValidation,
  uid,
  validateGraph,
  WORKFLOW_NODE_TYPE_META,
} from "@/lib/workflow-graph";

const NODE_WIDTH = 172;
const NODE_HALF_HEIGHT = 38;

function nodeCaption(node: WorkflowNode): string {
  if (node.type === "agent") return `${node.role || "Unassigned"} Agent`;
  const meta = WORKFLOW_NODE_TYPE_META.find(entry => entry.type === node.type);
  return meta?.label ?? node.type;
}

export function WorkflowDesigner() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { setBreadcrumbs } = useBreadcrumbs();
  const { pushToast } = useToastActions();

  const workflowQuery = useQuery({
    queryKey: ["workflowDefinitions", "detail", id],
    queryFn: () => workflowDefinitionsApi.get(id!),
    enabled: !!id,
  });
  const workflowView = useQueryView(workflowQuery);
  const workflow = workflowQuery.data;

  const versionsQuery = useQuery({
    queryKey: ["workflowDefinitions", "versions", id],
    queryFn: () => workflowDefinitionsApi.listVersions(id!),
    enabled: !!id,
  });

  const { selectedCompanyId } = useCompany();
  const agentsQuery = useQuery({
    queryKey: ["agents", "list", selectedCompanyId],
    queryFn: () => agentsApi.list(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });
  const agentOptions = useMemo(
    () => (agentsQuery.data ?? []).map(agent => ({ id: agent.id, name: agent.name, role: agent.role })),
    [agentsQuery.data],
  );

  const [graph, setGraph] = useState<WorkflowGraph | null>(null);
  const [dirty, setDirty] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [validation, setValidation] = useState<GraphValidation | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);

  const editable = workflow?.status === "draft";

  useEffect(() => {
    if (workflow) setBreadcrumbs([{ label: "Workflows", href: "/workflows" }, { label: workflow.name }]);
  }, [setBreadcrumbs, workflow]);

  // Seed local editable graph when the workflow loads and there are no unsaved edits.
  useEffect(() => {
    if (workflow && !dirty) {
      setGraph(structuredClone(workflow.graph));
      setSelectedId(current => current ?? workflow.graph.nodes.find(node => node.type === "agent")?.id ?? workflow.graph.nodes[0]?.id ?? null);
    }
  }, [workflow, dirty]);

  const saveMutation = useMutation({
    mutationFn: (next: WorkflowGraph) => workflowDefinitionsApi.update(id!, { graph: next }),
    onSuccess: async () => {
      setDirty(false);
      await queryClient.invalidateQueries({ queryKey: ["workflowDefinitions", "detail", id] });
      pushToast({ title: "Workflow saved", body: "Graph changes stored.", tone: "success" });
    },
    onError: error => pushToast({ title: "Save failed", body: describeError(error, { action: "save the workflow" }).body, tone: "error" }),
  });

  const statusMutation = useMutation({
    mutationFn: (status: "draft") => workflowDefinitionsApi.update(id!, { status }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["workflowDefinitions", "detail", id] });
      await queryClient.invalidateQueries({ queryKey: ["workflowDefinitions", "list"] });
      pushToast({ title: "Draft reopened", body: "You can edit the graph again.", tone: "success" });
    },
    onError: error => pushToast({ title: "Action failed", body: describeError(error, { action: "reopen the draft" }).body, tone: "error" }),
  });

  const publishMutation = useMutation({
    mutationFn: (payload: { version?: string; releaseNote?: string }) => workflowDefinitionsApi.publish(id!, payload),
    onSuccess: async () => {
      setPublishOpen(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["workflowDefinitions", "detail", id] }),
        queryClient.invalidateQueries({ queryKey: ["workflowDefinitions", "versions", id] }),
        queryClient.invalidateQueries({ queryKey: ["workflowDefinitions", "list"] }),
      ]);
      pushToast({ title: "Workflow published", body: "This version is now locked.", tone: "success" });
    },
    onError: error => pushToast({ title: "Publish failed", body: describeError(error, { action: "publish the workflow" }).body, tone: "error" }),
  });

  const selectedNode = useMemo(() => graph?.nodes.find(node => node.id === selectedId) ?? null, [graph, selectedId]);

  function mutateGraph(mutator: (draft: WorkflowGraph) => void) {
    setGraph(current => {
      if (!current) return current;
      const next = structuredClone(current);
      mutator(next);
      return next;
    });
    setDirty(true);
  }

  function updateNode(nodeId: string, patch: Partial<WorkflowNode>) {
    mutateGraph(draft => {
      const node = draft.nodes.find(entry => entry.id === nodeId);
      if (node) Object.assign(node, patch);
    });
  }

  function addNode(type: WorkflowNodeType) {
    const meta = WORKFLOW_NODE_TYPE_META.find(entry => entry.type === type);
    if (!meta || !graph) return;
    const index = graph.nodes.length;
    const node = createNode(`n_${uid()}`, meta.label, type, type === "agent" || type === "debate" ? "DEV" : "", 28 + (index % 4) * 220, 48 + Math.floor(index / 4) * 178);
    mutateGraph(draft => draft.nodes.push(node));
    setSelectedId(node.id);
  }

  function deleteNode(nodeId: string) {
    mutateGraph(draft => {
      draft.nodes = draft.nodes.filter(node => node.id !== nodeId);
      draft.edges = draft.edges.filter(edge => edge.from !== nodeId && edge.to !== nodeId);
    });
    setSelectedId(null);
  }

  if (!id) return <EmptyState placement="upper" message="Workflow not found." />;
  if (workflowQuery.isLoading || workflowView.kind === "reconnecting") return <PageSkeleton variant="issues-list" />;
  if (workflowView.kind === "error") {
    return <QueryErrorState error={workflowView.error} action="load the workflow" onRetry={workflowView.retry} retrying={workflowView.isFetching} />;
  }
  if (!workflow || !graph) return <EmptyState placement="upper" message="Workflow not found." />;

  const canvasWidth = Math.max(840, ...graph.nodes.map(node => node.x + 220));
  const canvasHeight = Math.max(560, ...graph.nodes.map(node => node.y + 140));

  return (
    <div className="min-w-0 max-w-full space-y-4">
      <Button variant="ghost" size="sm" className="w-fit" onClick={() => navigate("/workflows")}>
        <ArrowLeft className="mr-1 h-4 w-4" />
        All workflows
      </Button>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-lg bg-muted text-primary">
            <WorkflowIcon className="h-6 w-6" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight">{workflow.name}</h1>
              <Badge variant={workflow.status === "published" ? "default" : workflow.status === "draft" ? "secondary" : "outline"}>
                {workflow.status}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground">{workflow.taskType} · v{workflow.version}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setValidation(validateGraph(graph))}>
            <Check className="mr-1 h-4 w-4" />
            Validate
          </Button>
          {editable ? (
            <>
              <Button variant="outline" size="sm" disabled={!dirty || saveMutation.isPending} onClick={() => saveMutation.mutate(graph)}>
                Save
              </Button>
              <Button
                size="sm"
                disabled={publishMutation.isPending}
                onClick={() => {
                  const result = validateGraph(graph);
                  if (result.errors.length) {
                    setValidation(result);
                    return;
                  }
                  setPublishOpen(true);
                }}
              >
                <Check className="mr-1 h-4 w-4" />
                Publish
              </Button>
            </>
          ) : (
            <Button size="sm" disabled={statusMutation.isPending} onClick={() => statusMutation.mutate("draft")}>
              Reopen as draft
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[180px_minmax(0,1fr)_300px]">
        <aside className="space-y-2">
          <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Node library</div>
          <p className="text-xs text-muted-foreground">{editable ? "Click to add a node." : "Reopen a draft to edit."}</p>
          <div className="space-y-1.5">
            {WORKFLOW_NODE_TYPE_META.map(meta => (
              <button
                key={meta.type}
                type="button"
                disabled={!editable}
                onClick={() => addNode(meta.type)}
                title={meta.description}
                className="flex w-full items-center gap-2 rounded-md border border-border bg-card px-2 py-1.5 text-left text-sm hover:border-foreground/20 disabled:opacity-50"
              >
                {meta.label}
              </button>
            ))}
          </div>
        </aside>

        <div className="min-w-0 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">{graph.nodes.length} nodes · {graph.edges.length} connections</span>
            {editable ? (
              <Button variant="outline" size="sm" onClick={() => setConnectOpen(true)}>
                <Link2 className="mr-1 h-4 w-4" />
                Connect nodes
              </Button>
            ) : null}
          </div>
          <GraphCanvas
            graph={graph}
            width={canvasWidth}
            height={canvasHeight}
            selectedId={selectedId}
            editable={!!editable}
            onSelect={setSelectedId}
            onMoveNode={(nodeId, x, y) => updateNode(nodeId, { x, y })}
          />
        </div>

        <aside className="min-w-0">
          <NodeInspector
            node={selectedNode}
            editable={!!editable}
            agents={agentOptions}
            nodes={graph?.nodes ?? []}
            onChange={patch => selectedNode && updateNode(selectedNode.id, patch)}
            onDelete={() => selectedNode && deleteNode(selectedNode.id)}
          />
        </aside>
      </div>

      <VersionHistory query={versionsQuery} />

      {connectOpen ? (
        <ConnectDialog
          graph={graph}
          onClose={() => setConnectOpen(false)}
          onConnect={(from, to, label) => {
            if (from === to) {
              pushToast({ title: "Invalid connection", body: "Self connections are not allowed.", tone: "warn" });
              return;
            }
            if (graph.edges.some(edge => edge.from === from && edge.to === to)) {
              pushToast({ title: "Already connected", body: "That connection already exists.", tone: "warn" });
              return;
            }
            mutateGraph(draft => draft.edges.push(createEdge(from, to, label)));
            setConnectOpen(false);
          }}
          onRemove={edgeId => mutateGraph(draft => { draft.edges = draft.edges.filter(edge => edge.id !== edgeId); })}
          editable={!!editable}
        />
      ) : null}

      {validation ? (
        <ValidationDialog validation={validation} onClose={() => setValidation(null)} />
      ) : null}

      {publishOpen ? (
        <PublishDialog
          currentVersion={workflow.version}
          pending={publishMutation.isPending}
          onClose={() => setPublishOpen(false)}
          onPublish={(version, releaseNote) => publishMutation.mutate({ version, releaseNote })}
        />
      ) : null}
    </div>
  );
}

function GraphCanvas({
  graph,
  width,
  height,
  selectedId,
  editable,
  onSelect,
  onMoveNode,
}: {
  graph: WorkflowGraph;
  width: number;
  height: number;
  selectedId: string | null;
  editable: boolean;
  onSelect: (id: string) => void;
  onMoveNode: (id: string, x: number, y: number) => void;
}) {
  const dragRef = useRef<{ id: string; startX: number; startY: number; originX: number; originY: number } | null>(null);

  function handlePointerDown(event: React.PointerEvent, node: WorkflowNode) {
    onSelect(node.id);
    if (!editable || event.button !== 0) return;
    dragRef.current = { id: node.id, startX: event.clientX, startY: event.clientY, originX: node.x, originY: node.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function handlePointerMove(event: React.PointerEvent) {
    const drag = dragRef.current;
    if (!drag) return;
    const x = Math.max(0, Math.round((drag.originX + (event.clientX - drag.startX)) / 4) * 4);
    const y = Math.max(0, Math.round((drag.originY + (event.clientY - drag.startY)) / 4) * 4);
    onMoveNode(drag.id, x, y);
  }
  function endDrag() {
    dragRef.current = null;
  }

  return (
    <div className="relative max-h-[640px] overflow-auto rounded-lg border border-border bg-muted/30">
      <div className="relative" style={{ width, height }}>
        <svg className="pointer-events-none absolute inset-0 h-full w-full" style={{ width, height }}>
          <defs>
            <marker id="wf-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
              <path d="M0 0L7 3.5 0 7Z" className="fill-muted-foreground" />
            </marker>
          </defs>
          {graph.edges.map(edge => {
            const from = graph.nodes.find(node => node.id === edge.from);
            const to = graph.nodes.find(node => node.id === edge.to);
            if (!from || !to) return null;
            const x1 = from.x + NODE_WIDTH;
            const y1 = from.y + NODE_HALF_HEIGHT;
            const x2 = to.x;
            const y2 = to.y + NODE_HALF_HEIGHT;
            const mid = (x1 + x2) / 2;
            const path = `M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`;
            return (
              <g key={edge.id}>
                <path d={path} fill="none" strokeWidth={1.6} className="stroke-muted-foreground" markerEnd="url(#wf-arrow)" />
                {edge.label ? (
                  <text x={(x1 + x2) / 2} y={Math.min(y1, y2) - 8} textAnchor="middle" className="fill-muted-foreground text-[11px]">
                    {edge.label}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
        {graph.nodes.map(node => (
          <div
            key={node.id}
            onPointerDown={event => handlePointerDown(event, node)}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            style={{ left: node.x, top: node.y, width: NODE_WIDTH }}
            className={`absolute select-none rounded-lg border bg-card px-3 py-2 shadow-sm ${editable ? "cursor-grab" : "cursor-pointer"} ${
              node.id === selectedId ? "border-primary ring-2 ring-primary/20" : "border-border"
            }`}
          >
            <div className="text-sm font-semibold leading-tight">{node.name}</div>
            <div className="mt-1 text-[11px] text-muted-foreground">{nodeCaption(node)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function NodeInspector({
  node,
  editable,
  agents,
  nodes,
  onChange,
  onDelete,
}: {
  node: WorkflowNode | null;
  editable: boolean;
  agents: { id: string; name: string; role: string }[];
  nodes: WorkflowNode[];
  onChange: (patch: Partial<WorkflowNode>) => void;
  onDelete: () => void;
}) {
  const {selectedCompanyId}=useCompany();
  const {data:availableWorkflows}=useQuery({queryKey:["workflowDefinitions","list",selectedCompanyId],queryFn:()=>workflowDefinitionsApi.list(selectedCompanyId!),enabled:!!selectedCompanyId});
  if (!node) {
    return (
      <Card>
        <CardContent className="py-4 text-sm text-muted-foreground">Select a node from the canvas.</CardContent>
      </Card>
    );
  }
  const disabled = !editable;
  return (
    <Card>
      <CardContent className="space-y-3 py-4">
        <div>
          <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Node inspector</div>
          <div className="text-sm font-semibold">{node.name}</div>
          <div className="text-xs text-muted-foreground">{node.id} · {editable ? "Draft" : "Read-only"}</div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="node-name">Node name</Label>
          <Input id="node-name" value={node.name} disabled={disabled} onChange={event => onChange({ name: event.target.value })} />
        </div>
        {node.type === "agent" || node.type === "debate" ? (
          <div className="space-y-1.5">
            <Label htmlFor="node-role">{node.type === "debate" ? "Primary role" : "Required role"}</Label>
            <NativeSelect id="node-role" value={node.role} disabled={disabled} onChange={event => onChange({ role: event.target.value })}>
              {WORKFLOW_AGENT_ROLES.map(role => <option key={role} value={role}>{role}</option>)}
            </NativeSelect>
          </div>
        ) : null}
        {node.type === "debate" ? (
          <div className="space-y-1.5">
            <Label htmlFor="node-debate-opponent">Opponent role</Label>
            <NativeSelect
              id="node-debate-opponent"
              value={node.debate?.opponentRole ?? ""}
              disabled={disabled}
              onChange={event => onChange({ debate: { opponentRole: event.target.value, rounds: node.debate?.rounds ?? 2 } })}
            >
              {WORKFLOW_AGENT_ROLES.map(role => <option key={role} value={role}>{role}</option>)}
            </NativeSelect>
            <Label htmlFor="node-debate-rounds">Debate rounds</Label>
            <Input
              id="node-debate-rounds"
              type="number"
              min={1}
              max={6}
              value={node.debate?.rounds ?? 2}
              disabled={disabled}
              onChange={event => onChange({ debate: { opponentRole: node.debate?.opponentRole ?? "", rounds: Math.min(6, Math.max(1, Number(event.target.value) || 1)) } })}
            />
            <p className="text-xs text-muted-foreground">The two roles exchange arguments for this many rounds, then the primary role resolves one decision as the handoff.</p>
          </div>
        ) : null}
        {node.type === "agent" ? (
          <div className="space-y-1.5">
            <Label htmlFor="node-agent">Bound agent</Label>
            <NativeSelect
              id="node-agent"
              value={node.agentId ?? ""}
              disabled={disabled}
              onChange={event => onChange({ agentId: event.target.value || null })}
            >
              <option value="">Resolve by role at run time</option>
              {agents.map(agent => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}{agent.role && agent.role !== "general" ? ` · ${agent.role}` : ""}
                </option>
              ))}
            </NativeSelect>
            <p className="text-xs text-muted-foreground">The agent that actually performs this step when the task runs.</p>
          </div>
        ) : null}
        {node.type === "agent" ? (
          <div className="space-y-1.5">
            <Label htmlFor="node-runtime">Runtime</Label>
            <NativeSelect
              id="node-runtime"
              value={node.runtime || "DeepSeek Harness"}
              disabled={disabled}
              onChange={event => onChange({ runtime: event.target.value })}
            >
              {WORKFLOW_RUNTIMES.map(runtime => <option key={runtime} value={runtime}>{runtime}</option>)}
            </NativeSelect>
            <p className="text-xs text-muted-foreground">DeepSeek Harness runs this step via the dsh agent (tools, file edits). Direct DeepSeek is a plain chat call.</p>
          </div>
        ) : null}
        {node.type === "agent" ? (
          <div className="space-y-1.5">
            <Label htmlFor="node-outputs">Output contract keys</Label>
            <Input id="node-outputs" value={node.outputs} disabled={disabled} onChange={event => onChange({ outputs: event.target.value })} />
          </div>
        ) : null}
        {node.type === "condition" ? (
          <div className="space-y-1.5">
            <Label htmlFor="node-condition">Routing expression</Label>
            <Textarea id="node-condition" value={node.condition} disabled={disabled} onChange={event => onChange({ condition: event.target.value })} />
          </div>
        ) : null}
        {node.type === "command" || node.type === "integration" ? (
          <div className="space-y-1.5">
            <Label htmlFor="node-command">Approved command</Label>
            <Textarea id="node-command" value={node.command} disabled={disabled} onChange={event => onChange({ command: event.target.value })} />
          </div>
        ) : null}
        {node.type === "subflow" ? <div className="space-y-1.5"><Label htmlFor="node-subflow">Nested workflow</Label><NativeSelect id="node-subflow" disabled={disabled} value={node.subflowId??""} onChange={event=>onChange({subflowId:event.target.value||undefined})}><option value="">Choose a workflow</option>{availableWorkflows?.map(workflow=><option key={workflow.id} value={workflow.id}>{workflow.name}</option>)}</NativeSelect><p className="text-xs text-muted-foreground">Expanded and frozen when execution starts. Recursive subflows are rejected.</p></div> : null}
        {node.type === "integration" ? <div className="space-y-2"><Label htmlFor="node-integration-url">HTTP endpoint (optional)</Label><Input id="node-integration-url" disabled={disabled} value={node.integration?.url??""} placeholder="https://service.example/webhook" onChange={event=>onChange({integration:event.target.value?{url:event.target.value,method:node.integration?.method??"POST"}:undefined})}/><NativeSelect aria-label="Integration HTTP method" disabled={disabled} value={node.integration?.method??"POST"} onChange={event=>onChange({integration:{url:node.integration?.url??"",method:event.target.value as "GET"|"POST"}})}><option value="POST">POST run context</option><option value="GET">GET endpoint</option></NativeSelect><p className="text-xs text-muted-foreground">Uses the HTTP endpoint when configured, otherwise the approved command. Requires human approval before making a request.</p></div> : null}
        <div className="space-y-1.5">
          <Label htmlFor="node-instructions">Instructions</Label>
          <Textarea id="node-instructions" value={node.instructions} disabled={disabled} onChange={event => onChange({ instructions: event.target.value })} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1.5">
            <Label htmlFor="node-timeout">Timeout (min)</Label>
            <Input id="node-timeout" type="number" min={0} value={node.timeout} disabled={disabled} onChange={event => onChange({ timeout: Math.max(0, Number(event.target.value) || 0) })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="node-retries">Automatic retries</Label>
            <Input id="node-retries" type="number" min={0} value={0} disabled onChange={event => onChange({ retries: Math.max(0, Number(event.target.value) || 0) })} />
          </div>
        </div>
        {node.type === "verification" || node.type === "command" || node.type === "integration" ? (
          <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Review loop</div>
            <div className="space-y-1.5">
              <Label htmlFor="node-reviews">Reviews node</Label>
              <NativeSelect id="node-reviews" disabled={disabled} value={node.reviewsNodeId ?? ""} onChange={event => onChange({ reviewsNodeId: event.target.value || undefined })}>
                <option value="">Infer from incoming connections</option>
                {nodes.filter(other => other.id !== node.id && (other.type === "agent" || other.type === "command")).map(other => (
                  <option key={other.id} value={other.id}>{other.name}</option>
                ))}
              </NativeSelect>
              <p className="text-xs text-muted-foreground">When this gate does not pass, the work goes back to this node to be fixed, then is re-checked.</p>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="h-4 w-4 rounded border-border accent-primary" disabled={disabled} checked={!!node.humanReview} onChange={event => onChange({ humanReview: event.target.checked })} />
              Require human review (ask a person to decide on this node's result)
            </label>
            <div className="space-y-1.5">
              <Label htmlFor="node-review-rounds">Max fix rounds (before escalating to a human)</Label>
              <Input id="node-review-rounds" type="number" min={0} max={10} placeholder="default" value={node.reviewRounds ?? ""} disabled={disabled} onChange={event => onChange({ reviewRounds: event.target.value === "" ? undefined : Math.min(10, Math.max(0, Number(event.target.value) || 0)) })} />
            </div>
          </div>
        ) : null}
        {editable && node.type !== "start" && node.type !== "end" ? (
          <Button variant="destructive" size="sm" className="w-full" onClick={onDelete}>
            <Trash2 className="mr-1 h-4 w-4" />
            Delete node
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ConnectDialog({
  graph,
  editable,
  onClose,
  onConnect,
  onRemove,
}: {
  graph: WorkflowGraph;
  editable: boolean;
  onClose: () => void;
  onConnect: (from: string, to: string, label: string) => void;
  onRemove: (edgeId: string) => void;
}) {
  const [from, setFrom] = useState(graph.nodes[0]?.id ?? "");
  const [to, setTo] = useState(graph.nodes[1]?.id ?? graph.nodes[0]?.id ?? "");
  const [label, setLabel] = useState("");
  const nameOf = (nodeId: string) => graph.nodes.find(node => node.id === nodeId)?.name ?? nodeId;

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Workflow connections</DialogTitle>
          <DialogDescription>Connect an upstream node to a downstream node. Add a label for conditional branches.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>Source node</Label>
            <NativeSelect value={from} onChange={event => setFrom(event.target.value)}>
              {graph.nodes.map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label>Destination node</Label>
            <NativeSelect value={to} onChange={event => setTo(event.target.value)}>
              {graph.nodes.map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label>Condition / edge label</Label>
            <Input value={label} placeholder="e.g. Pass or Fail" onChange={event => setLabel(event.target.value)} />
          </div>
          <Button size="sm" disabled={!editable} onClick={() => onConnect(from, to, label.trim())}>
            <Plus className="mr-1 h-4 w-4" />
            Add connection
          </Button>

          <div className="space-y-1.5 border-t border-border pt-3">
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Existing connections</div>
            {graph.edges.length === 0 ? (
              <p className="text-sm text-muted-foreground">No connections yet.</p>
            ) : (
              graph.edges.map(edge => (
                <div key={edge.id} className="flex items-center justify-between gap-2 text-sm">
                  <span>
                    {nameOf(edge.from)} → {nameOf(edge.to)}
                    {edge.label ? <span className="ml-1 text-muted-foreground">({edge.label})</span> : null}
                  </span>
                  {editable ? (
                    <Button size="icon-sm" variant="ghost" aria-label="Remove connection" onClick={() => onRemove(edge.id)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ValidationDialog({ validation, onClose }: { validation: GraphValidation; onClose: () => void }) {
  const ok = validation.errors.length === 0;
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Workflow validation</DialogTitle>
          <DialogDescription>
            {ok ? "Graph structure passed the static checks." : `Resolve ${validation.errors.length} blocking issue(s) before publishing.`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {(ok ? ["Start, End, connectivity and supported references are valid."] : validation.errors).map((message, index) => (
            <div key={index} className={`flex items-start gap-2 text-sm ${ok ? "text-foreground" : "text-destructive"}`}>
              {ok ? <Check className="mt-0.5 h-4 w-4 shrink-0" /> : <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />}
              <span>{message}</span>
            </div>
          ))}
          {validation.warnings.map((message, index) => (
            <div key={`warn-${index}`} className="flex items-start gap-2 text-sm text-muted-foreground">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{message}</span>
            </div>
          ))}
          <p className="text-xs text-muted-foreground">Static checks only. No runtime, permission or full schema validation.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PublishDialog({
  currentVersion,
  pending,
  onClose,
  onPublish,
}: {
  currentVersion: string;
  pending: boolean;
  onClose: () => void;
  onPublish: (version: string, releaseNote: string) => void;
}) {
  const [version, setVersion] = useState(currentVersion);
  const [releaseNote, setReleaseNote] = useState("");
  const valid = /^\d{1,4}\.\d{1,4}$/.test(version.trim());
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Publish workflow</DialogTitle>
          <DialogDescription>Publishing locks this version. Existing executions keep their original version.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="pub-version">Version</Label>
            <Input id="pub-version" value={version} onChange={event => setVersion(event.target.value)} aria-invalid={!valid} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pub-note">Release notes</Label>
            <Textarea id="pub-note" value={releaseNote} onChange={event => setReleaseNote(event.target.value)} placeholder="What changed in this version?" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!valid || pending} onClick={() => onPublish(version.trim(), releaseNote.trim())}>
            <Check className="mr-1 h-4 w-4" />
            Publish version
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function VersionHistory({
  query,
}: {
  query: UseQueryResult<WorkflowDefinitionVersion[]>;
}) {
  const versions = query.data ?? [];
  if (versions.length === 0) return null;
  return (
    <Card>
      <CardContent className="space-y-2 py-4">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Clock className="h-4 w-4" />
          Version history
        </div>
        {versions.map(version => (
          <div key={version.id} className="flex items-center justify-between border-t border-border py-2 text-sm first:border-t-0">
            <div>
              <div className="font-medium">v{version.version}</div>
              <div className="text-xs text-muted-foreground">
                {new Date(version.createdAt).toLocaleDateString()} · {version.releaseNote || "Published"}
              </div>
            </div>
            <Badge variant="outline">{version.snapshot.graph.nodes.length} nodes</Badge>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
