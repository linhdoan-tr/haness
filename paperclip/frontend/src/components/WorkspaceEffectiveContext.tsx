import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, ShieldCheck } from "lucide-react";
import type { WorkspaceContextPreview, WorkspaceContextRole } from "@paperclipai/shared";
import { workspaceHubApi } from "@/api/workspace-hub";
import { projectsApi } from "@/api/projects";
import { describeError } from "@/api/errors";
import { Button } from "./ui/button";
import { NativeSelect } from "./ui/select";
import { Badge } from "./ui/badge";

export function WorkspaceContextEvidence({preview}: {preview: WorkspaceContextPreview}) {
  const context = preview.manifest;
  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(preview, null, 2)], {type: "application/json"}));
    const link = document.createElement("a"); link.href = url; link.download = `context-${preview.hash.slice(0, 12)}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <div className="space-y-4" aria-live="polite">
    <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border bg-muted/30 p-4"><div className="min-w-0"><p className="flex items-center gap-2 font-semibold"><ShieldCheck className="size-4"/>Context v{context.version} · auth epoch {context.authEpoch}</p><p className="mt-2 break-all font-mono text-xs text-muted-foreground">SHA-256 {preview.hash}</p><p className="mt-2 text-xs text-muted-foreground">Ước lượng {context.estimatedTokens.toLocaleString("vi-VN")} / {context.tokenBudget.toLocaleString("vi-VN")} token · Preview hết hạn {new Date(preview.expiresAt).toLocaleTimeString("vi-VN")}</p></div><Button size="sm" variant="outline" onClick={download}><Download className="size-4"/>Manifest JSON</Button></div>
    {context.blockers.length ? <section className="rounded-lg border border-destructive/30 p-4"><h4 className="text-sm font-semibold text-destructive">Chưa thể chạy · {context.blockers.length} blocker</h4><ul className="mt-2 space-y-2 text-sm">{context.blockers.map((blocker, index) => <li key={`${blocker.code}-${index}`}><span className="font-medium">{blocker.code}</span><p className="text-muted-foreground">{blocker.message}</p></li>)}</ul></section> : <p className="text-sm text-muted-foreground">Không có blocker trong phạm vi local pilot. Preview không cấp credential; start sẽ kiểm tra quyền và fingerprint lại.</p>}
    {context.warnings.length ? <ul className="space-y-2 rounded-lg border border-border p-3 text-sm text-muted-foreground">{context.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul> : null}
    {context.repositories.map(repository => <div key={repository.id} className="space-y-1 rounded-lg border border-border p-3"><p className="text-sm font-medium">{repository.name}</p><p className="break-all font-mono text-xs text-muted-foreground">Source fingerprint: {repository.directoryHash ?? "Unavailable"}</p><p className="break-all font-mono text-xs text-muted-foreground">Git commit: {repository.commit ?? "Thư mục không có Git ref"}</p></div>)}
    <div className="overflow-x-auto rounded-lg border border-border"><table className="w-full text-left text-sm"><thead className="bg-muted/40 text-xs text-muted-foreground"><tr><th className="p-3">Tài nguyên / provenance</th><th className="p-3">Quyết định</th><th className="p-3">Lý do</th></tr></thead><tbody>{context.resources.map(resource => <tr key={resource.id}><td className="border-t border-border p-3"><p className="font-medium">{resource.name}</p><p className="break-all text-xs text-muted-foreground">{resource.reference || resource.kind}{resource.revision ? ` · ${resource.revision}` : ""}</p></td><td className="border-t border-border p-3"><Badge variant="outline">{resource.selection === "included" ? "Included" : resource.selection === "on_demand" ? "On demand" : "Excluded"}</Badge></td><td className="border-t border-border p-3 text-xs text-muted-foreground">{resource.reason}</td></tr>)}</tbody></table>{!context.resources.length ? <p className="p-4 text-sm text-muted-foreground">Chưa khai báo context resource; chỉ áp dụng instructions của profile.</p> : null}</div>
    <details className="rounded-lg border border-border p-3"><summary className="cursor-pointer text-sm font-medium">Instructions sẽ gửi vào execution</summary><pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-words text-sm">{context.instructions || "Không có instructions bổ sung."}</pre></details>
  </div>;
}

export function WorkspaceEffectiveContext({projectId, companyId}: {projectId: string; companyId: string}) {
  const [profileId, setProfileId] = useState(""); const [versionId, setVersionId] = useState(""); const [repositoryId, setRepositoryId] = useState("");
  const [role, setRole] = useState<WorkspaceContextRole>("developer");
  const profiles = useQuery({queryKey: ["projectWorkspaceProfiles", projectId], queryFn: () => projectsApi.listWorkspaceProfiles(projectId, companyId)});
  const published = (profiles.data ?? []).filter(profile => profile.currentPublishedVersion !== null);
  const selectedProfile = published.find(profile => profile.id === profileId) ?? published.find(profile => profile.isPrimary) ?? published[0];
  const versions = useQuery({queryKey: ["projectWorkspaceProfiles", projectId, selectedProfile?.id, "versions"], queryFn: () => projectsApi.listWorkspaceProfileVersions(projectId, selectedProfile!.id, companyId), enabled: !!selectedProfile});
  const selectedVersion = (versions.data ?? []).find(version => version.id === versionId) ?? (versions.data ?? []).find(version => version.version === selectedProfile?.currentPublishedVersion);
  const workspaces = useQuery({queryKey: ["projectWorkspaces", projectId], queryFn: () => projectsApi.listWorkspaces(projectId, companyId)});
  const sources = (workspaces.data ?? []).filter(workspace => selectedVersion?.config.repositoryWorkspaceIds.includes(workspace.id));
  const selectedRepository = repositoryId || (sources.length === 1 ? sources[0].id : "");
  const preview = useMutation({mutationFn: () => workspaceHubApi.preview(projectId, companyId, {versionId: selectedVersion!.id, ...(selectedRepository ? {repositoryWorkspaceId: selectedRepository} : {}), role})});
  const failed = profiles.isError || versions.isError || workspaces.isError;
  return <section className="space-y-5"><div><h3 className="text-lg font-semibold">Effective Context</h3><p className="mt-1 text-sm text-muted-foreground">Xem context được chọn, phiên bản nguồn và các lý do chặn trước khi tạo run. Role chỉ chọn context mặc định, không cấp quyền.</p></div>
    {failed ? <div role="alert" className="text-sm text-destructive">Không tải được baseline.<Button variant="ghost" size="sm" onClick={() => {profiles.refetch(); versions.refetch(); workspaces.refetch();}}>Thử lại</Button></div> : null}
    {!profiles.isPending && !published.length ? <p className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">Chưa có profile được publish. Tạo profile, gửi duyệt và publish baseline để xem context.</p> : <div className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <label className="space-y-1 text-sm">Profile<NativeSelect value={selectedProfile?.id ?? ""} onChange={event => {setProfileId(event.target.value); setVersionId(""); setRepositoryId(""); preview.reset();}}>{published.map(profile => <option key={profile.id} value={profile.id}>{profile.publishedConfig?.name ?? profile.profileKey}</option>)}</NativeSelect></label>
      <label className="space-y-1 text-sm">Phiên bản<NativeSelect value={selectedVersion?.id ?? ""} onChange={event => {setVersionId(event.target.value); setRepositoryId(""); preview.reset();}}>{(versions.data ?? []).map(version => <option key={version.id} value={version.id}>v{version.version}</option>)}</NativeSelect></label>
      <label className="space-y-1 text-sm">Role<NativeSelect value={role} onChange={event => {setRole(event.target.value as WorkspaceContextRole); preview.reset();}}>{["analyst", "architect", "developer", "qa", "reviewer"].map(value => <option key={value}>{value}</option>)}</NativeSelect></label>
      <label className="space-y-1 text-sm">Workspace nguồn<NativeSelect value={selectedRepository} onChange={event => {setRepositoryId(event.target.value); preview.reset();}}><option value="">Chọn workspace</option>{sources.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}</NativeSelect></label>
    </div>}
    <Button variant="outline" disabled={!selectedVersion?.config.hub || preview.isPending} onClick={() => preview.mutate()}>{preview.isPending ? "Đang resolve context…" : "Resolve & kiểm tra context"}</Button>
    {selectedVersion && !selectedVersion.config.hub ? <p className="text-sm text-muted-foreground">Phiên bản cũ chưa có Hub registry. Lưu cấu hình Hub và publish phiên bản mới để dùng preview.</p> : null}
    {preview.isError ? <p role="alert" className="text-sm text-destructive">{describeError(preview.error).body}</p> : null}
    {preview.data ? <WorkspaceContextEvidence preview={preview.data}/> : null}
  </section>;
}
