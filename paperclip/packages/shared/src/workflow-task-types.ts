/** Suggested classifications; workflow taskType remains an open string for company-specific work. */
export const DEFAULT_WORKFLOW_TASK_TYPE = "Feature Development";

export const WORKFLOW_TASK_TYPE_GROUPS = [
  { label: "Software engineering", types: [
    "Feature Development", "Enhancement", "Bug Fix", "Hotfix", "Refactoring", "Code Review",
    "Technical Debt", "Maintenance", "API Development", "Integration", "Automation", "Chore", "Dependency Update", "Compatibility Fix",
  ] },
  { label: "Planning & analysis", types: [
    "Task", "Epic", "User Story", "Subtask", "Spike", "Planning", "Estimation",
    "Business Analysis", "Requirements Analysis", "Product Discovery",
  ] },
  { label: "Design & architecture", types: [
    "Technical Design", "Architecture Design", "UX Research", "UX Design", "UI Design", "Design Review", "Prototype",
  ] },
  { label: "Quality & testing", types: [
    "Test Development", "Test Execution", "Regression Testing", "Integration Testing", "End-to-End Testing",
    "Performance Testing", "Accessibility Testing", "User Acceptance Testing", "API Testing", "Smoke Testing", "Load Testing",
  ] },
  { label: "Security & compliance", types: [
    "Security Review", "Security Fix", "Vulnerability Assessment", "Penetration Testing", "Compliance Audit",
  ] },
  { label: "Data & AI", types: [
    "Database Change", "Database Migration", "Data Migration", "Data Analysis", "Data Engineering",
    "Data Quality", "Model Development", "Model Evaluation",
  ] },
  { label: "Delivery & operations", types: [
    "DevOps", "CI/CD", "Infrastructure", "Configuration Change", "Deployment", "Release",
    "Monitoring", "Incident Response", "Backup & Recovery", "Environment Setup", "Rollback", "Observability", "Disaster Recovery",
  ] },
  { label: "Research & documentation", types: [
    "Research", "Investigation", "Root Cause Analysis", "Documentation", "Technical Writing", "Technical Training",
  ] },
] as const;

export const WORKFLOW_TASK_TYPES: readonly string[] = WORKFLOW_TASK_TYPE_GROUPS.flatMap(group => [...group.types]);

/** Merge only the caller's company-visible types; keep existing custom classifications available. */
export function workflowTaskTypeGroups(existingTypes: readonly string[] = []): Array<{ label: string; types: string[] }> {
  const seen = new Set(WORKFLOW_TASK_TYPES.map(value => value.toLocaleLowerCase()));
  const custom: string[] = [];
  for (const existing of existingTypes) {
    const type = existing.trim();
    const key = type.toLocaleLowerCase();
    if (!type || type.length > 120 || seen.has(key)) continue;
    seen.add(key);
    custom.push(type);
  }
  return [
    ...WORKFLOW_TASK_TYPE_GROUPS.map(group => ({ label: group.label, types: [...group.types] })),
    ...(custom.length ? [{ label: "Custom task types", types: custom.sort((a, b) => a.localeCompare(b)) }] : []),
  ];
}
