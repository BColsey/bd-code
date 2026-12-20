import { assert, it } from "@effect/vitest";

import { piModelCapabilities } from "./modelCapabilities.ts";

const thinkingOptions = (model: unknown) => {
  const descriptor = piModelCapabilities(model, "high").optionDescriptors?.find(
    (option) => option.id === "thinking",
  );
  return descriptor !== undefined && "options" in descriptor
    ? descriptor.options.map((option) => option.id)
    : [];
};

it("offers OMP's advertised efforts in canonical order plus off", () => {
  const model = {
    reasoning: true,
    thinking: {
      mode: "effort",
      efforts: ["max", "high", "low", "xhigh", "medium", "low", "other"],
    },
  };
  assert.deepEqual(thinkingOptions(model), ["off", "low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(thinkingOptions({ ...model, reasoning: false }), []);
});

it("falls back to Pi's thinkingLevelMap or defaults without usable efforts", () => {
  for (const efforts of [undefined, [], "high", ["other", null]]) {
    const model = { reasoning: true, thinking: { efforts } };
    assert.deepEqual(thinkingOptions(model), ["off", "minimal", "low", "medium", "high"]);
    assert.deepEqual(
      thinkingOptions({ ...model, thinkingLevelMap: { minimal: null, xhigh: "xhigh" } }),
      ["off", "low", "medium", "high", "xhigh"],
    );
  }
});
