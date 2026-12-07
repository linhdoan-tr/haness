import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SidebarShell } from "./SidebarShell";

describe("SidebarShell collapsed navigation", () => {
  const content = {
    children: createElement("a", { href: "/expanded" }, "Expanded navigation"),
    collapsedContent: createElement("a", { href: "/tasks", "aria-label": "Tasks" }, "Task icon"),
  };

  it("keeps collapsed destinations reachable instead of hiding the sidebar", () => {
    const html = renderToStaticMarkup(createElement(SidebarShell, { ...content, open: false }));
    expect(html).toContain('href="/tasks"');
    expect(html).not.toContain('href="/expanded"');
    expect(html).not.toContain("inert=");
    expect(html).toContain("var(--sidebar-rail-width)");
  });

  it("restores expanded navigation without leaving duplicate rail links", () => {
    const html = renderToStaticMarkup(createElement(SidebarShell, { ...content, open: true }));
    expect(html).toContain('href="/expanded"');
    expect(html).not.toContain('href="/tasks"');
    expect(html).toContain("width:240px");
  });
});
