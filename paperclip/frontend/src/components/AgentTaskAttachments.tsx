import { useRef, useState } from "react";
import type { AgentTaskInputRef } from "@paperclipai/shared";
import { Upload, Paperclip, Trash2 } from "lucide-react";
import { assetsApi } from "@/api/assets";
import { describeError } from "@/api/errors";
import { Button } from "@/components/ui/button";

export function AgentTaskAttachments({ companyId, taskId, inputs, disabled, onChange, onUploadingChange }: {
  companyId: string; taskId: string; inputs: AgentTaskInputRef[]; disabled: boolean;
  onChange: (inputs: AgentTaskInputRef[]) => void; onUploadingChange: (uploading: boolean) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const latest = useRef(inputs);
  latest.current = inputs;
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  async function upload(files: File[]) {
    if (disabled || busy.current || !files.length) return;
    if (latest.current.length + files.length > 50) { setError("A task supports up to 50 input references. Remove an input before uploading more files."); return; }
    busy.current = true; setUploading(true); onUploadingChange(true); setError("");
    const failures: string[] = [];
    try {
      for (const file of files) {
        try {
          const asset = await assetsApi.uploadImage(companyId, file, `agent-tasks/${taskId}`);
          const next = [...latest.current, { kind: "Attachment", ref: asset.contentPath, name: file.name }];
          latest.current = next;
          onChange(next);
        } catch (err) { failures.push(`${file.name}: ${describeError(err, { action: "upload the file" }).body}`); }
      }
      if (failures.length) setError(failures.join("\n"));
    } finally { busy.current = false; setUploading(false); onUploadingChange(false); }
  }
  return <div className="space-y-3">
    <div className={`rounded-lg border border-dashed p-5 text-center ${dragging ? "border-ring bg-accent" : "border-input bg-background"}`}
      onDragOver={event => { event.preventDefault(); if (!disabled && !uploading) setDragging(true); }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
      onDrop={event => { event.preventDefault(); setDragging(false); void upload(Array.from(event.dataTransfer.files)); }}>
      <Upload className="mx-auto mb-2 h-5 w-5 text-muted-foreground" />
      <p className="text-sm font-medium">Drop files here to attach them to this task</p>
      <p className="mt-1 text-xs text-muted-foreground">Images, PDFs, documents and reference files. Save changes to include them in the task specification.</p>
      <input ref={picker} type="file" multiple className="hidden" aria-label="Attach task files" disabled={disabled || uploading}
        onChange={event => { void upload(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
      <Button className="mt-3" size="sm" variant="outline" disabled={disabled || uploading} onClick={() => picker.current?.click()}>{uploading ? "Uploading files…" : "Choose files"}</Button>
    </div>
    <div aria-live="polite">{uploading ? <p className="text-sm text-muted-foreground">Uploading attachments…</p> : null}</div>
    {error ? <p role="alert" className="whitespace-pre-wrap text-sm text-destructive">{error}</p> : null}
    {inputs.map((input, index) => input.kind === "Attachment" && input.ref.startsWith("/api/assets/") ? <div key={`${input.ref}-${index}`} className="flex items-center gap-2 rounded-md border border-border px-3 py-2">
      <Paperclip className="h-4 w-4 shrink-0 text-muted-foreground" />
      <a href={input.ref} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-sm underline underline-offset-4">{input.name || "Attached file"}</a>
      <Button size="icon-sm" variant="ghost" disabled={disabled || uploading} aria-label={`Remove ${input.name || "attachment"}`} onClick={() => onChange(inputs.filter((_, position) => position !== index))}><Trash2 className="h-4 w-4" /></Button>
    </div> : null)}
  </div>;
}
