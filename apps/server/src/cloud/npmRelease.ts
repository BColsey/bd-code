import {
  ServerNpmReleaseError,
  type ServerNpmRelease,
  type ServerNpmReleaseInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

// Fork (bd/adr/0009): the npm release lookup served the self-update planner. It reached the npm
// registry or ran npm; with no self-update there is nothing to look up, and it reaches nothing.

export class NpmRelease extends Context.Service<
  NpmRelease,
  {
    readonly get: (
      input: ServerNpmReleaseInput,
    ) => Effect.Effect<ServerNpmRelease | null, ServerNpmReleaseError>;
  }
>()("t3/cloud/npmRelease") {}

export const NO_SELF_UPDATE_REASON =
  "BD Code does not update itself, so it looks up no release. Install the new release on this machine by hand.";

const refuse: NpmRelease["Service"]["get"] = () =>
  Effect.fail(new ServerNpmReleaseError({ reason: NO_SELF_UPDATE_REASON }));

export const make: Effect.Effect<NpmRelease["Service"]> = Effect.sync(() =>
  NpmRelease.of({ get: refuse }),
);

export const layer = Layer.effect(NpmRelease, make);
