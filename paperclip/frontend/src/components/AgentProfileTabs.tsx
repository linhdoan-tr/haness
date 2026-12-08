import { useState, type ReactNode } from "react";
import { AgentImportDialog } from "./AgentImportDialog";
import { useCompany } from "@/context/CompanyContext";
import { Button } from "./ui/button";
import { useLocation, useNavigate } from "@/lib/router";
import { KiroConnectionCard } from "./integrations/KiroConnectionCard";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./ui/tabs";

export function AgentProfileTabs({ children }: { children: ReactNode }) {
    const { selectedCompanyId } = useCompany();
    const [importOpen, setImportOpen] = useState(false);
    const location = useLocation();
    const navigate = useNavigate();
    const selected = new URLSearchParams(location.search).get("tab") === "profile" ? "profile" : "agent";
    return <Tabs value={selected} onValueChange={value => {
        const params = new URLSearchParams(location.search);
        if (value === "profile") params.set("tab", "profile"); else params.delete("tab");
        navigate(`${location.pathname}${params.size ? `?${params}` : ""}`, { replace: true });
    }} className="flex h-full min-h-0 flex-col gap-4">
        {importOpen && selectedCompanyId && <AgentImportDialog key={selectedCompanyId} companyId={selectedCompanyId} onClose={() => setImportOpen(false)}/>}
        <div className="mx-4 flex shrink-0 flex-wrap items-center justify-between gap-2"><TabsList variant="line" aria-label="Agent management">
            <TabsTrigger value="agent">Agent</TabsTrigger>
            <TabsTrigger value="profile">Profile</TabsTrigger>
        </TabsList>{selected === "agent" && selectedCompanyId && <Button variant="outline" onClick={() => setImportOpen(true)}>Import agents</Button>}</div>
        <TabsContent value="agent" className="min-h-0 flex-1">{children}</TabsContent>
        <TabsContent value="profile" className="overflow-auto px-4 pb-6">
            <div className="max-w-3xl space-y-4">
                <div><h1 className="text-xl font-semibold">Profiles</h1>
                    <p className="mt-1 text-sm text-muted-foreground">Manage your personal execution profiles. Each user has one Kiro profile, shared across their agents.</p></div>
                <KiroConnectionCard/>
            </div>
        </TabsContent>
    </Tabs>;
}

