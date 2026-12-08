/**
 * Additive context layers for workflow execution.
 *
 * These are purely additive upgrades on top of the existing model, where nodes
 * in a run hand off through a single shared `transcript` (string[]) and a shared
 * workspace on disk. Nothing here mutates or discards the transcript: the full
 * per-step output is always retained in run history. Each layer is opt-in and a
 * no-op unless configured, so default workflows keep byte-identical behavior.
 *
 *  1. Transcript summariser — when the accumulated transcript injected into a
 *     node's prompt would exceed a configured character budget, condense the
 *     older entries (keep headers + an excerpt) while keeping the most recent
 *     entries verbatim. A projection for the prompt only; the source transcript
 *     is untouched. Gated by PAPERCLIP_TASK_TRANSCRIPT_MAXCHARS (unset = off).
 *
 *  2. Handoff artifacts — a second, structured channel alongside the transcript.
 *     A step may emit a ```paperclip:handoff``` block; its keys survive even when
 *     the prose transcript is summarised, and are presented to later steps as the
 *     authoritative handoff. Opt-in by content: no block emitted = no effect.
 *
 *  3. Structured debate — a `debate` node runs a bounded back-and-forth between
 *     two roles and resolves it into one consolidated decision that enters the
 *     shared transcript (and a handoff artifact). The graph still sees one node,
 *     so the sequential pipeline is preserved. Opt-in: only `debate` nodes use it.
 */

import type { WorkflowNode } from "@paperclipai/shared";

/* ----------------------------- (1) summariser ----------------------------- */

export interface TranscriptCompactionOptions {
  /** Character budget for the joined transcript. <=0 disables compaction. */
  maxChars: number;
  /** How many of the most recent entries to keep verbatim. */
  keepRecent: number;
}

/** Read the compaction options from the environment (unset/invalid = disabled). */
export function transcriptCompactionOptions(env: NodeJS.ProcessEnv = process.env): TranscriptCompactionOptions {
  const maxChars = Number.parseInt(env.PAPERCLIP_TASK_TRANSCRIPT_MAXCHARS ?? "", 10);
  const keepRecent = Number.parseInt(env.PAPERCLIP_TASK_TRANSCRIPT_KEEP_RECENT ?? "", 10);
  return {
    maxChars: Number.isFinite(maxChars) && maxChars > 0 ? maxChars : 0,
    keepRecent: Number.isFinite(keepRecent) && keepRecent >= 0 ? keepRecent : 3,
  };
}

const JOIN = "\n\n---\n\n";

/**
 * Condense the transcript so the joined prompt fits `maxChars`, keeping the most
 * recent `keepRecent` entries verbatim and summarising older ones into a single
 * labelled block. Pure and total: returns `entries` unchanged when compaction is
 * off or unnecessary, and never throws.
 */
export function compactTranscript(entries: string[], options: TranscriptCompactionOptions): string[] {
  const { maxChars, keepRecent } = options;
  if (maxChars <= 0 || entries.length === 0) return entries;
  if (entries.join(JOIN).length <= maxChars) return entries;

  const keep = Math.max(0, Math.min(keepRecent, entries.length));
  const recent = keep > 0 ? entries.slice(-keep) : [];
  const older = keep > 0 ? entries.slice(0, -keep) : entries.slice();
  if (older.length === 0) return entries;

  const recentLen = recent.join(JOIN).length;
  const perEntry = Math.max(160, Math.floor((maxChars - recentLen - 200) / older.length));

  const lines = older.map(entry => {
    const newline = entry.indexOf("\n");
    const header = (newline === -1 ? entry : entry.slice(0, newline)).replace(/^#+\s*/, "").trim() || "step";
    const body = (newline === -1 ? "" : entry.slice(newline + 1)).replace(/\s+/g, " ").trim();
    const excerpt = body.slice(0, perEntry);
    return `- ${header}: ${excerpt}${body.length > excerpt.length ? " …" : ""}`;
  });

  const block = `### Earlier steps (condensed to fit context; full output retained in run history)\n${lines.join("\n")}`;
  return [block, ...recent];
}

/* -------------------------- (2) handoff artifacts -------------------------- */

const HANDOFF_FENCE = /```paperclip:handoff\s*([\s\S]*?)```/g;
const MAX_ARTIFACTS = 20;
const MAX_KEY = 80;
const MAX_VALUE = 2000;

/**
 * Extract handoff artifacts from a step's output. Accepts either a JSON object of
 * string→(string|serialisable) inside the fence, or `key: value` lines. Best-effort:
 * malformed blocks contribute nothing and this never throws. Bounded in count/size.
 */
export function parseHandoffArtifacts(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!text) return out;
  const add = (rawKey: string, rawValue: string) => {
    const key = rawKey.trim().slice(0, MAX_KEY);
    const value = rawValue.trim().slice(0, MAX_VALUE);
    if (key && value && Object.keys(out).length < MAX_ARTIFACTS) out[key] = value;
  };
  for (const match of text.matchAll(HANDOFF_FENCE)) {
    const body = (match[1] ?? "").trim();
    if (!body) continue;
    let parsed = false;
    try {
      const obj = JSON.parse(body) as unknown;
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
          add(key, typeof value === "string" ? value : JSON.stringify(value));
        }
        parsed = true;
      }
    } catch {
      /* fall through to line parsing */
    }
    if (!parsed) {
      for (const line of body.split("\n")) {
        const sep = line.indexOf(":");
        if (sep > 0) add(line.slice(0, sep), line.slice(sep + 1));
      }
    }
  }
  return out;
}

/** Render accepted handoff artifacts as an authoritative prompt section (empty when none). */
export function renderHandoffArtifacts(artifacts: Record<string, string> | undefined): string {
  const keys = artifacts ? Object.keys(artifacts) : [];
  if (keys.length === 0) return "";
  const body = keys.map(key => `#### ${key}\n${artifacts![key]}`).join("\n\n");
  return `Accepted handoff artifacts from earlier steps (authoritative — prefer these over the prose above where they conflict):\n${body}`;
}

/* ----------------------------- (3) debate node ----------------------------- */

export interface DebateConfig {
  opponentRole: string;
  rounds: number;
}

/** Resolve a debate node's two participants and round count, or null if unconfigured. */
export function debateConfig(node: Pick<WorkflowNode, "debate">): DebateConfig | null {
  const debate = node.debate;
  const opponentRole = debate?.opponentRole?.trim();
  if (!opponentRole) return null;
  const rounds = Math.min(Math.max(1, Math.floor(debate?.rounds ?? 2) || 1), 6);
  return { opponentRole, rounds };
}

export interface DebateTurn {
  role: string;
  round: number;
  side: "open" | "rebut" | "consolidate";
  text: string;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)} …` : text).trim();

/**
 * Run a bounded proponent⇄opponent debate and resolve it into one decision.
 * `speak` is injected (model/engine call) so the orchestration is pure and
 * unit-testable. Returns the consolidated output (which carries a handoff
 * artifact) plus the full turn log. Never fewer than one round.
 */
export async function orchestrateDebate(opts: {
  topic: string;
  primaryRole: string;
  opponentRole: string;
  rounds: number;
  speak: (args: { role: string; side: DebateTurn["side"]; instruction: string }) => Promise<string>;
  maxTurnChars?: number;
}): Promise<{ output: string; turns: DebateTurn[] }> {
  const rounds = Math.min(Math.max(1, Math.floor(opts.rounds) || 1), 6);
  const maxTurn = opts.maxTurnChars ?? 4000;
  const turns: DebateTurn[] = [];
  const log = () => (turns.length ? turns.map(t => `[${t.role} · round ${t.round}] ${t.text}`).join("\n\n") : "(none yet)");

  for (let round = 1; round <= rounds; round++) {
    const open = await opts.speak({
      role: opts.primaryRole,
      side: "open",
      instruction: `${opts.topic}\n\nDebate so far:\n${log()}\n\nAs the ${opts.primaryRole}, make or refine your proposal for round ${round}. Be concrete and concise; do not repeat earlier points verbatim.`,
    });
    turns.push({ role: opts.primaryRole, round, side: "open", text: clip(open, maxTurn) });

    const rebut = await opts.speak({
      role: opts.opponentRole,
      side: "rebut",
      instruction: `${opts.topic}\n\nDebate so far:\n${log()}\n\nAs the ${opts.opponentRole}, critically challenge the ${opts.primaryRole}'s latest proposal: name concrete risks, gaps, or stronger alternatives. Be specific and concise.`,
    });
    turns.push({ role: opts.opponentRole, round, side: "rebut", text: clip(rebut, maxTurn) });
  }

  const decision = await opts.speak({
    role: opts.primaryRole,
    side: "consolidate",
    instruction: `${opts.topic}\n\nFull debate:\n${log()}\n\nAs the ${opts.primaryRole}, resolve the debate into ONE final decision that accounts for the ${opts.opponentRole}'s valid points. State the decision and the key rationale. This is the handoff to the next step.`,
  });
  turns.push({ role: opts.primaryRole, round: rounds, side: "consolidate", text: clip(decision, maxTurn) });

  const handoff = JSON.stringify({ debate_decision: clip(decision, 1800) });
  const output = `## Debate decision (${opts.primaryRole} ⇄ ${opts.opponentRole})\n\n${decision.trim()}\n\n<details><summary>Debate transcript (${turns.length} turns)</summary>\n\n${log()}\n\n</details>\n\n\`\`\`paperclip:handoff\n${handoff}\n\`\`\``;
  return { output, turns };
}
