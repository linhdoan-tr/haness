import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { kiroApi } from "@/api/kiro";
import { describeError } from "@/api/errors";
import { Button } from "@/components/ui/button";

export const kiroConnectionKey = ["kiro", "connection"] as const;

function StatusPill({ status }: { status: string }) {
  const map: Record<string, string> = {
    verified: "text-emerald-600 dark:text-emerald-400",
    error: "text-destructive",
    unverified: "text-muted-foreground",
  };
  const label = status === "verified" ? "Verified" : status === "error" ? "Error" : "Not verified";
  return <span className={`text-xs ${map[status] ?? "text-muted-foreground"}`}>{label}</span>;
}

/** File picker row that shows the chosen file name. */
function FilePick({
  label,
  hint,
  file,
  existing,
  onPick,
  disabled,
}: {
  label: string;
  hint: string;
  file: File | null;
  existing: boolean;
  onPick: (f: File | null) => void;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-1">
      <label className="text-xs text-muted-foreground block">{label}</label>
      <div className="flex items-center gap-2">
        <input ref={ref} type="file" accept="application/json,.json" className="hidden" disabled={disabled}
          onChange={(e) => onPick(e.target.files?.[0] ?? null)} />
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => ref.current?.click()}>
          Choose file
        </Button>
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          {file ? file.name : existing ? "Uploaded — choose a file to replace" : "No file selected"}
        </span>
      </div>
      <p className="text-(length:--text-micro) text-muted-foreground">{hint}</p>
    </div>
  );
}

/**
 * Per-user Kiro credentials: upload the Kiro IDE auth token file and the AWS
 * SSO cache file to connect your own Kiro profile. Credentials are stored
 * encrypted and scoped to you.
 */
export function KiroConnectionCard() {
  const queryClient = useQueryClient();
  const [authFile, setAuthFile] = useState<File | null>(null);
  const [ssoFile, setSsoFile] = useState<File | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const connectionQuery = useQuery({ queryKey: kiroConnectionKey, queryFn: () => kiroApi.getConnection() });
  const connection = connectionQuery.data?.connection ?? null;
  const connected = connectionQuery.data?.connected ?? false;

  const invalidate = () => queryClient.invalidateQueries({ queryKey: kiroConnectionKey });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const authToken = await authFile!.text();
      const ssoToken = ssoFile ? await ssoFile.text() : null;
      return kiroApi.saveConnection({ authToken, ssoToken });
    },
    onSuccess: () => {
      setError(null);
      setAuthFile(null);
      setSsoFile(null);
      setNotice("Kiro credentials saved. Run Test to verify against Kiro.");
      void invalidate();
    },
    onError: (err) => { setNotice(null); setError(describeError(err).body); },
  });

  const testMutation = useMutation({
    mutationFn: () => kiroApi.test(),
    onSuccess: (r) => { setError(null); setNotice(`Connected to Kiro (region ${r.region}${r.accountLabel ? `, ${r.accountLabel}` : ""}).`); void invalidate(); },
    onError: (err) => { setNotice(null); setError(describeError(err).body); void invalidate(); },
  });

  return (
    <section className="rounded-lg border border-border bg-card p-5 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-medium">Kiro (your account)</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Upload your two Kiro credential files to connect your own Kiro profile. This is personal to you.
          </p>
        </div>
        {connected ? <StatusPill status={connection?.status ?? "unverified"} /> : <span className="text-xs text-muted-foreground">Not connected</span>}
      </div>

      {notice && <div className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground">{notice}</div>}
      {error && <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</div>}

      {connected && (
        <div className="rounded-md border border-border bg-background px-3 py-2 text-xs text-muted-foreground space-y-0.5">
          {connection?.accountLabel && <div>Account: <span className="text-foreground">{connection.accountLabel}</span></div>}
          {connection?.region && <div>Region: <span className="text-foreground">{connection.region}</span></div>}
          <div>SSO file: <span className="text-foreground">{connection?.hasSsoToken ? "uploaded" : "not provided"}</span></div>
          {connection?.lastVerifiedAt && <div>Last verified: <span className="text-foreground">{new Date(connection.lastVerifiedAt).toLocaleString()}</span></div>}
          {connection?.status === "error" && connection.lastError && <div className="text-destructive">Last error: {connection.lastError}</div>}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <FilePick
          label="Kiro auth token file"
          hint="kiro-auth-token.json from Kiro IDE (refreshToken, accessToken, profileArn)."
          file={authFile}
          existing={connection?.hasAuthToken ?? false}
          onPick={setAuthFile}
          disabled={saveMutation.isPending}
        />
        <FilePick
          label="AWS SSO token file"
          hint="AWS SSO cache JSON (clientId, clientSecret, refreshToken). Optional for Builder ID."
          file={ssoFile}
          existing={connection?.hasSsoToken ?? false}
          onPick={setSsoFile}
          disabled={saveMutation.isPending}
        />
      </div>

      <div className="flex gap-2">
        <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending || !authFile}>
          {saveMutation.isPending ? "Saving…" : connected ? "Replace credentials" : "Save credentials"}
        </Button>
        <Button variant="outline" onClick={() => testMutation.mutate()} disabled={!connected || testMutation.isPending}>
          {testMutation.isPending ? "Testing…" : "Test"}
        </Button>
        {connected && (
          <Button variant="ghost" onClick={() => { kiroApi.deleteConnection().then(() => invalidate()); }}>
            Disconnect
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Files are stored encrypted and used only to connect your Kiro profile. In Kiro IDE the token file is at
        {" "}<code>~/.aws/sso/cache/kiro-auth-token.json</code>.
      </p>
    </section>
  );
}
