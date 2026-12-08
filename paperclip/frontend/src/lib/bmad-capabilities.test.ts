import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseBmadCapabilities } from "./bmad-capabilities";
import { AGENT_DETAIL_NAVIGATION, parseAgentDetailView } from "../pages/agent-detail-navigation";
const manifest = JSON.parse(readFileSync(new URL("../../../packages/bmad-catalog/generated/bmad.json", import.meta.url), "utf8")) as { roles: Array<{ id: string; persona: string }>; files: Array<{ path: string }> };
const files = manifest.files.map(file => file.path);
function role(id: string) { return manifest.roles.find(item => item.id === id)!.persona; }
describe("BMAD role skill inventory", () => {
  it("shows Skills in agent navigation and keeps its direct route", () => {
    expect(AGENT_DETAIL_NAVIGATION.flatMap(section => section.items).some(item => item.value === "skills")).toBe(true);
    expect(parseAgentDetailView("skills")).toBe("skills");
  });
  it("extracts every shipped role, including map commands, nested developer steps and multiline review", () => {
    for (const item of manifest.roles) expect(parseBmadCapabilities(item.persona, files).commands.length, item.id).toBeGreaterThan(0);
    expect(parseBmadCapabilities(role("bmad-orchestrator"), files).commands.some(command => command.name === "*agent")).toBe(true);
    expect(parseBmadCapabilities(role("dev"), files).commands.find(command => command.name === "*develop-story")?.description).toContain("order-of-execution");
    expect(parseBmadCapabilities(role("qa"), files).commands.find(command => command.name === "*review {story}")?.description).toContain("review");
  });
  it("lists analyst templates and checks real bundle availability", () => {
    const result = parseBmadCapabilities(role("analyst"), files);
    expect(result.commands.some(command => command.name === "*create-project-brief")).toBe(true);
    expect(result.resources).toContainEqual({ category: "templates", name: "project-brief-tmpl.yaml", path: ".bmad-core/templates/project-brief-tmpl.yaml", available: true });
    expect(parseBmadCapabilities(role("analyst"), []).resources.every(resource => !resource.available)).toBe(true);
  });
  it("does not silently hide invalid role definitions", () => {
    expect(() => parseBmadCapabilities("missing yaml", [])).toThrow("no YAML");
  });
});
