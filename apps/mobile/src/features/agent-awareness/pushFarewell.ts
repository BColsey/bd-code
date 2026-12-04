import { EnvironmentSessionFarewell } from "@t3tools/client-runtime/connection";
import { pushSessionFarewell } from "@t3tools/client-runtime/state/push-devices";
import * as Layer from "effect/Layer";

import { supportsAgentAwarenessPush } from "./capabilities";

/**
 * Ends this session's push registration before an environment is removed from this phone. It sits in
 * the connection platform layer because the registry reads it where `remove` runs. Kept apart from
 * `pushRegistration.ts`, which needs the connection runtime and would make the layer import a cycle.
 */
export const layerPushSessionFarewell = Layer.succeed(
  EnvironmentSessionFarewell,
  pushSessionFarewell({ canRegister: supportsAgentAwarenessPush }),
);
