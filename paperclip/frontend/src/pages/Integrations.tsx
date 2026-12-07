import {useEffect} from "react";
import {useCompany} from "@/context/CompanyContext";
import {useBreadcrumbs} from "@/context/BreadcrumbContext";
import {GitlabConnectionCard} from "@/components/integrations/GitlabConnectionCard";
import {JiraConnectionCard} from "@/components/integrations/JiraConnectionCard";
import {KiroConnectionCard} from "@/components/integrations/KiroConnectionCard";

/**
 * Dedicated page for org-level integration connections (GitLab, Jira). These
 * connection settings used to be scattered across the project/Jira pages; they
 * live here now so repositories and issue tracking share one place to connect.
 */
export function IntegrationsPage() {
    const {selectedCompanyId} = useCompany();
    const {setBreadcrumbs} = useBreadcrumbs();

    useEffect(() => {
        setBreadcrumbs([{label: "Integrations"}]);
    }, [setBreadcrumbs]);

    if (!selectedCompanyId) {
        return <div className="mx-auto max-w-3xl p-6 text-sm text-muted-foreground">Select an organization to configure
            integrations.</div>;
    }

    return (
        <div className="mx-auto max-w-3xl space-y-8 p-6">
            <div>
                <h1 className="text-xl font-semibold">Integrations</h1>
                <p className="mt-1 text-sm text-muted-foreground">
                    Connect external tools once for this organization. Repositories and issue tracking use these
                    connections.
                </p>
            </div>

            <div className="space-y-4">
                <h2 className="text-sm font-semibold text-muted-foreground">Organization</h2>
                <GitlabConnectionCard companyId={selectedCompanyId}/>
                <JiraConnectionCard companyId={selectedCompanyId}/>
            </div>

            <div className="space-y-4">
                <h2 className="text-sm font-semibold text-muted-foreground">Personal</h2>
                <KiroConnectionCard/>
            </div>
        </div>
    );
}
