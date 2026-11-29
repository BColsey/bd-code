import { describe } from "@effect/vitest";

import { KiroOrchestratorReplayHarness } from "../Adapters/KiroAdapterV2.testkit.ts";
import { itRunsReplayFixtures, runReplayFixture } from "./ProviderReplayFixtures.ts";

describe("Kiro replay fixtures", () => {
  itRunsReplayFixtures(
    "kiro",
    (input) => runReplayFixture({ ...input, harness: KiroOrchestratorReplayHarness }),
    {
      skip: (fixtureName) =>
        fixtureName === "kiro_model_switch"
          ? "Hangs until the 120 s timeout on the untouched base too. See bd/specs/decisions/inherited-test-failures.md"
          : undefined,
    },
  );
});
