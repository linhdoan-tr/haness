import type { AgentTaskStepEvidence, StepVerification } from "@paperclipai/shared";

/** Reconstruct gate outcomes from durable evidence. A checkpoint replay must not
 * turn a previously rejected result into success by dropping its failure flag. */
export function persistedGateFailure(step: {verification?: StepVerification | null; evidence?: AgentTaskStepEvidence | null}) {
  if (step.verification?.pass === false) return {feedback: step.verification.feedback, issues: step.verification.issues, route: step.verification.route};
  const command = step.evidence?.command;
  if (command && command.exitCode !== 0) return {feedback: `Command failed: ${command.value} (exit ${command.exitCode ?? "unknown"})`, issues: [(command.stderr || command.stdout || "").slice(-2000)].filter(Boolean)};
  return undefined;
}
