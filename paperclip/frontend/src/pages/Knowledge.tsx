import { useEffect } from "react";
import { useCompany } from "@/context/CompanyContext";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { KnowledgeHub } from "@/components/knowledge/KnowledgeHub";

export function KnowledgePage() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  useEffect(() => setBreadcrumbs([{ label: "Knowledge Management" }]), [setBreadcrumbs]);
  // Unmount document, editor and retrieval state when switching companies.
  return selectedCompanyId
    ? <KnowledgeHub key={selectedCompanyId} companyId={selectedCompanyId} />
    : <div className="p-6 text-sm text-muted-foreground">Select a company to manage knowledge.</div>;
}
