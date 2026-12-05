import { EnvironmentId } from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  environmentReleaseCheckAtom,
  releaseCheckError,
  releaseCheckValue,
} from "./environmentUpdateCheck";

function makeRegistry() {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => undefined;
    },
  });
  const flush = () => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  };
  return { registry, flush };
}

// Fork (bd/adr/0009): the phone looks up no release. The check still reads the server's version
// (one request to the environment itself) and then reports no update, without a fetch anywhere.
describe("environmentReleaseCheckAtom", () => {
  it("reports no update and reaches no release host", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { registry, flush } = makeRegistry();
    const atom = environmentReleaseCheckAtom(EnvironmentId.make("env-current"));
    const unmount = registry.mount(atom);

    registry.set(atom, async () => "0.0.40");
    await vi.waitFor(() => {
      expect(releaseCheckValue(registry.get(atom))).not.toBeNull();
    });
    expect(releaseCheckValue(registry.get(atom))).toEqual({
      fromVersion: "0.0.40",
      targetVersion: null,
    });
    expect(releaseCheckError(registry.get(atom))).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    unmount();
    flush();
  });
});
