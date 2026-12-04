// The egress test's session (bd/specs/egress-test.md), driven in a browser of its own behind the
// recording proxy that bd/egress-test/session.ts sets up: `@e2e-dev/web` 0.15.5 launches Chromium
// with no proxy setting, so the browser is playwright-core's. Under `vp run scenarios` the
// variables are absent and the test skips.
import { expect } from "e2e";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { chromium } from "playwright-core";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { APP_DIR, T3_HOME } from "../e2e.config.ts";
import { run } from "./shell.ts";
import { runPromise, test, WEB } from "./t3.ts";

const LOG = process.env.BD_EGRESS_LOG;
const PROXY = process.env.BD_EGRESS_PROXY;
const PROXY_LOG = process.env.BD_EGRESS_PROXY_LOG;
const SETTING = process.env.BD_EGRESS_SETTING;
const ready =
  LOG !== undefined &&
  PROXY !== undefined &&
  PROXY_LOG !== undefined &&
  SETTING !== undefined &&
  SETTING !== "";

test(
  "A scripted session reaches loopback and the allow-list only",
  {
    ...WEB,
    timeout: 300_000,
    video: "off",
    skip: ready
      ? false
      : "Runs only through node bd/egress-test/session.ts, which sets the hook, the proxy and the logs.",
  },
  async ({ app, t3 }) => {
    await t3.project("egress", {
      "package.json": JSON.stringify({ name: "egress" }),
      "src/math.ts": "export const sum = 1 + 1;\n",
    });
    const baseUrl = app.baseUrl ?? "";
    const browser = await chromium.launch({
      headless: true,
      proxy: { server: PROXY ?? "" },
      handleSIGINT: false,
      handleSIGTERM: false,
    });
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      // Signs in the way the pairing page does; the context's cookies then cover its pages.
      const credential = await runPromise(
        FileSystem.FileSystem.pipe(
          Effect.flatMap((fs) => fs.readFileString(`${T3_HOME}/browser-dev-token`)),
        ),
      );
      const signedIn = await context.request.post(`${baseUrl}/api/auth/browser-session`, {
        data: { credential },
      });
      expect(signedIn.status()).toBe(200);

      const page = await context.newPage();
      await page.goto(baseUrl, { waitUntil: "load" });
      // A fresh home makes the first render slow: migrations and Vite's dependency scan run
      // before the composer appears, and a second session starts colder than the first.
      await page.getByRole("textbox").fill("Give me a short tour", { timeout: 120_000 });
      await page.getByRole("textbox").press("Enter");
      await page
        .getByText("This turn is a replay.", { exact: false })
        .first()
        .waitFor({ state: "visible", timeout: 120_000 });

      await page.goto(`${baseUrl}/settings/general`, { waitUntil: "load" });
      // Anything that runs in the background gets its twenty seconds.
      await page.waitForTimeout(20_000);
      // The providers page is where a provider's version advisory would be looked up.
      await page.goto(`${baseUrl}/settings/providers`, { waitUntil: "load" });
      await page.waitForTimeout(10_000);
      // Evidence of where the session ended up, beside the logs.
      const screenshot = await runPromise(
        Effect.gen(function* () {
          const path = yield* Path.Path;
          return path.join(path.dirname(PROXY_LOG ?? "."), "settings.png");
        }),
      );
      await page.screenshot({ path: screenshot });
    } finally {
      await browser.close();
    }

    // The verdict on the session so far. The runner analyses again once the harness has stopped
    // the app, and that is the run's verdict.
    const hostEnvironment = await runPromise(HostProcess.Environment);
    // A bare environment: the analyzer is the test's tool, not a process under test.
    const analysis = await runPromise(
      run(
        await runPromise(HostProcess.ExecutablePath),
        ["bd/egress-test/analyze.ts", LOG ?? "", PROXY_LOG ?? "", SETTING ?? ""],
        {
          cwd: APP_DIR,
          env: { PATH: hostEnvironment.PATH, HOME: hostEnvironment.HOME },
          allowExit: [0, 1],
        },
      ),
    );
    await runPromise(Console.log(analysis.stdout));
    expect(analysis.exitCode, analysis.stdout).toBe(0);
  },
);
