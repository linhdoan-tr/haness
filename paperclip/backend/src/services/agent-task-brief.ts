export function taskBrief(task: { title: string; type: string; spec: Record<string, unknown> }): string {
  const s = task.spec as Record<string, string | undefined>;
  const inputs = (task.spec.inputs ?? []) as Array<{ kind: string; ref: string; name?: string }>;
  const outputs = (task.spec.outputs ?? []) as string[];
  const descriptions = (task.spec.outputDescriptions ?? {}) as Record<string, string>;
  const parts = [
    `Task: ${task.title} (${task.type})`,
    s.objective ? `Objective: ${s.objective}` : "",
    s.scope ? `Scope: ${s.scope}` : "",
    s.exclude ? `Out of scope: ${s.exclude}` : "",
    s.expect ? `Expected behavior: ${s.expect}` : "",
    s.criteria ? `Acceptance criteria: ${s.criteria}` : "",
    s.command ? `Verification command: ${s.command}` : "",
    inputs.length ? `Input references:\n${inputs.map(input => `- ${input.kind}${input.name ? ` (${input.name})` : ""}: ${input.ref}`).join("\n")}` : "",
    outputs.length ? `Required deliverables:\n${outputs.map(output => `- ${output}${descriptions[output] ? `: ${descriptions[output]}` : ""}`).join("\n")}` : "",
  ];
  return parts.filter(Boolean).join("\n");
}

