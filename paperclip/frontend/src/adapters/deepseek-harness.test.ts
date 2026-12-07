import { describe, expect, it } from "vitest";
import { listAdapterOptions } from "./metadata";
import { findUIAdapter } from "./registry";

describe("DeepSeek Harness selection", () => {
  it("offers the installed harness as a selectable built-in adapter", () => {
    expect(listAdapterOptions()).toContainEqual({
      value: "deepseek_harness",
      label: "DeepSeek Harness",
      comingSoon: false,
      hidden: false,
      experimental: false,
    });
    expect(findUIAdapter("deepseek_harness")).not.toBeNull();
  });
});
