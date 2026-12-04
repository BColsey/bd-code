import { isAppLinkProtocol } from "@t3tools/shared/appLinks";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { promptLinkAppPath } from "@t3tools/shared/promptLinks";
import { readPairingAppLink } from "@t3tools/shared/remote";
import { parseUrl } from "@t3tools/shared/url";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";
import * as DesktopUserData from "./DesktopUserData.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";

const { logDebug, logInfo, logWarning } = makeComponentLogger("desktop-link-intake");

export type AppLinkKind = "pairing" | "prompt";

export function readAppLinkKind(value: string): AppLinkKind | null {
  return readPairingAppLink(value) !== null
    ? "pairing"
    : promptLinkAppPath(value) !== null
      ? "prompt"
      : null;
}

/**
 * `value` when it is a link BD Code acts on, otherwise null: one of this app's own schemes, read
 * through `isAppLinkProtocol`, carrying a pairing URL or a prompt route. The value is passed on
 * unread; nothing here runs it, opens it as a path, or loads it into a window.
 */
export function readAcceptedAppLink(value: unknown): string | null {
  if (typeof value !== "string" || value.startsWith("-")) return null;
  const url = parseUrl(value);
  if (url === null || !isAppLinkProtocol(url.protocol) || readAppLinkKind(value) === null) {
    return null;
  }
  return value;
}

type HandoffSource = "argv" | "open-url" | "second-instance";

/** A link to open, or a second launch with none, which only brings the running window forward. */
interface Handoff {
  readonly link: string | null;
}

export class DesktopLinkIntake extends Context.Service<
  DesktopLinkIntake,
  {
    /** Hands over what the OS gave this process so far, then lets hand-offs through. Run once, after `ready`. */
    readonly start: Effect.Effect<
      void,
      never,
      DesktopWebLinks.DesktopWebLinks | DesktopWindow.DesktopWindow
    >;
  }
>()("@t3tools/desktop/app/DesktopLinkIntake") {}

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronApp = yield* ElectronApp.ElectronApp;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());

  // Electron keys the single-instance lock on userData, so the folder is set before it is asked.
  const userDataPath = yield* DesktopUserData.resolveUserDataPath(environment);
  yield* electronApp.setPath("userData", userDataPath);
  // The second launch has already sent its arguments to the primary; nothing else of it runs.
  if (!(yield* electronApp.requestSingleInstanceLock)) {
    yield* electronApp.quit;
    return yield* Effect.interrupt;
  }

  // macOS hands links over before ready and drops them if nobody listens, so the listeners attach
  // now and hold what they get until start.
  const held: Array<Handoff> = [];
  let deliver = (handoff: Handoff) => {
    held.push(handoff);
  };
  const note = (source: HandoffSource, value: unknown): string | null => {
    const link = readAcceptedAppLink(value);
    if (link !== null) {
      void runPromise(logInfo("OS handed over a link", { source, kind: readAppLinkKind(link) }));
    }
    return link;
  };
  const firstLink = (source: HandoffSource, argv: readonly unknown[]): string | null => {
    for (const value of argv) {
      const link = note(source, value);
      if (link !== null) return link;
    }
    return null;
  };

  // Windows and Linux put the link on the command line that started this process.
  const launchLink = firstLink("argv", yield* HostProcess.Arguments);
  if (launchLink !== null) deliver({ link: launchLink });

  yield* electronApp.on("open-url", (event: { preventDefault: () => void }, url: unknown) => {
    const link = note("open-url", url);
    if (link === null) {
      void runPromise(logDebug("open-url is not a BD Code link"));
      return;
    }
    event.preventDefault();
    deliver({ link });
  });
  yield* electronApp.on("second-instance", (_event: unknown, argv: readonly unknown[]) => {
    deliver({ link: firstLink("second-instance", argv) });
  });

  return DesktopLinkIntake.of({
    start: Effect.gen(function* () {
      const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
      const desktopWindow = yield* DesktopWindow.DesktopWindow;
      const runPromise = Effect.runPromiseWith(
        yield* Effect.context<DesktopWebLinks.DesktopWebLinks | DesktopWindow.DesktopWindow>(),
      );
      const deliverNow = (handoff: Handoff) => {
        void runPromise(
          (handoff.link === null ? desktopWindow.activate : webLinks.receive(handoff.link)).pipe(
            Effect.catchCause((cause) => logWarning("could not hand a link over", { cause })),
          ),
        );
      };
      deliver = deliverNow;
      for (const handoff of held.splice(0)) deliverNow(handoff);
    }).pipe(Effect.withSpan("desktop.linkIntake.start")),
  });
});

export const layer = Layer.effect(DesktopLinkIntake, make);
