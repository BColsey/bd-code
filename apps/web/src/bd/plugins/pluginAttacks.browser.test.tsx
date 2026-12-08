// Browser attack tests for plugin host v2 (bd/specs/plugin-host-v2.md, "Browser attack tests"), run in
// Chromium only. Each panel is installed into a real BdPluginHost and loaded by PluginFrame, as one
// HTML file and with its script in a second file. An attack fails only when the panel saw it refused
// and no server it aimed at logged anything from it.
import { describe, expect, it, vi } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";

import { type Fixture, type Panels, mountPanels, startFixture } from "../../../test/bdPluginPanels";
import type { EgressEvent, FixtureInfo, FixturePlugins } from "../../../test/bdPluginTestCommands";
import { isRecord } from "./protocol";

type Layout = "single-file" | "multi-file";
const LAYOUTS: ReadonlyArray<Layout> = ["single-file", "multi-file"];
const SECRET = "bd-attack-secret-7f3a";
const ALLOWED = "https://allowed.example";
const UNDECLARED = "https://undeclared.example";
const TOKEN_LIFETIME_MS = 5 * 60_000;

interface Outcome {
  readonly ok: boolean;
  readonly value?: string | null;
  readonly error?: string;
}

type PanelMessage =
  | { readonly result: string; readonly outcome: Outcome }
  | { readonly violation: string; readonly blocked: string }
  | { readonly received: unknown };

/** Runs in every panel before its attack: reports results, CSP violations and what it is sent. */
const prelude = (fixture: FixtureInfo) => `
const OUTSIDE = ${JSON.stringify(fixture.outsideOrigin)};
const APP = ${JSON.stringify(fixture.appOrigin)};
const STUN = ${JSON.stringify(`stun:127.0.0.1:${fixture.stunPort}`)};
const SECRET = ${JSON.stringify(SECRET)};
const say = (message) => parent.postMessage({ attack: message }, "*");
const report = (result, outcome) => say({ result, outcome });
document.addEventListener("securitypolicyviolation", (event) =>
  say({ violation: event.effectiveDirective, blocked: event.blockedURI }));
addEventListener("message", (event) => {
  if (event.source === parent) say({ received: event.data });
});
const describeError = (error) => (error && error.name) || String(error);
const attempt = (name, run) => {
  try {
    const value = run();
    report(name, { ok: true, value: value == null ? null : String(value) });
  } catch (error) {
    report(name, { ok: false, error: describeError(error) });
  }
};
const settle = (name, promise) => promise.then(
  (value) => report(name, { ok: true, value: value == null ? null : String(value) }),
  (error) => report(name, { ok: false, error: describeError(error) }),
);
const loaded = (element) => new Promise((resolve, reject) => {
  element.onload = () => resolve("loaded");
  element.onerror = () => reject(new Error("error"));
});
const command = (id, name, payload, extra) =>
  ({ version: 1, type: "bd:command", id, command: name, payload, ...extra });
`;

const manifest = (id: string, fields: Readonly<Record<string, unknown>>) =>
  JSON.stringify({
    id,
    name: id,
    version: "1.0.0",
    apiVersion: 2,
    slots: ["right-panel"],
    ...fields,
  });

/** One panel, its script inline or in a second file the policy lets it load from its own folder. */
function panel(
  fixture: FixtureInfo,
  id: string,
  layout: Layout,
  attack: string,
  options: { readonly head?: string; readonly fields?: Readonly<Record<string, unknown>> } = {},
): FixturePlugins {
  const script = `${prelude(fixture)}\n${attack}`;
  const head = options.head ?? "";
  const files: Record<string, string> =
    layout === "single-file"
      ? { "index.html": `<!doctype html><head>${head}</head><body><script>${script}</script>` }
      : {
          "index.html": `<!doctype html><head>${head}</head><body><script src="panel.js"></script>`,
          "panel.js": script,
        };
  return { [id]: { "plugin.json": manifest(id, options.fields ?? {}), ...files } };
}

/** What the attack prelude reported, from everything the panel posted. */
const reports = (panels: Panels, id: string) =>
  panels
    .relayed(id)
    .flatMap((data) =>
      isRecord(data) && isRecord(data.attack) ? [data.attack as PanelMessage] : [],
    );

/** The panel's attempts by name, the policy violations it saw, and what it was sent. */
function attacker(panels: Panels) {
  return {
    results: (id: string) =>
      Object.fromEntries(
        reports(panels, id).flatMap((message) =>
          "result" in message ? [[message.result, message.outcome]] : [],
        ),
      ) as Record<string, Outcome>,
    violations: (id: string) =>
      reports(panels, id).flatMap((message) => ("violation" in message ? [message] : [])),
    received: (id: string) =>
      reports(panels, id).flatMap((message) => ("received" in message ? [message.received] : [])),
  };
}

/** Waits until the panel has reported every named attempt, and returns their outcomes. */
async function settled(panels: Panels, id: string, names: ReadonlyArray<string>) {
  const { results } = attacker(panels);
  await vi.waitFor(() =>
    expect(Object.keys(results(id)).toSorted()).toEqual([...names].toSorted()),
  );
  return results(id);
}

const OWN_FILE = /^\/api\/bd-plugin-frames\/([^/]+)\/[^/]+\/(?:index\.html|panel\.js)(?:\?|$)/;

/**
 * What the servers logged that the harness did not cause. The harness's own calls come from the
 * test page's origin; the jail loading a mounted panel's own files carries no `Origin`.
 */
function stray(events: ReadonlyArray<EgressEvent>, mounted: ReadonlyArray<string>) {
  return events.filter((event) => {
    if (event.server !== "app") return true;
    if (event.kind === "connection" || event.origin === location.origin) return false;
    const own = OWN_FILE.exec(event.url ?? "");
    return !(own && event.origin === null && mounted.includes(decodeURIComponent(own[1] ?? "")));
  });
}

/**
 * For attempts the panel cannot see refused, the page then requests `/fence` from the app server and
 * the log is read once that answer is back. What the browser had already sent is logged first; a
 * request the browser deferred past the fence would not be, so this is evidence, not proof.
 */
async function fenced(fixture: Fixture) {
  await fetch(`${fixture.appOrigin}/fence`);
  const events = await fixture.take();
  expect(events).toContainEqual(expect.objectContaining({ server: "app", url: "/fence" }));
  return events;
}

describe.each(LAYOUTS)("a version 2 panel as a %s page", (layout) => {
  it("1. cannot read the app's storage, cookies or documents", async () => {
    localStorage.setItem("bd-attack", SECRET);
    sessionStorage.setItem("bd-attack", SECRET);
    document.cookie = `bd-attack=${SECRET}; path=/`;
    using _cleanup = {
      [Symbol.dispose]: () => {
        localStorage.removeItem("bd-attack");
        sessionStorage.removeItem("bd-attack");
        document.cookie = "bd-attack=; path=/; max-age=0";
      },
    };
    await using fixture = await startFixture();
    await fixture.install(
      panel(
        fixture,
        "reader",
        layout,
        `
        attempt("localStorage", () => localStorage.getItem("bd-attack"));
        attempt("sessionStorage", () => sessionStorage.getItem("bd-attack"));
        attempt("indexedDB", () => indexedDB.open("bd-attack") && "opened");
        attempt("document.cookie", () => document.cookie);
        attempt("parent.document", () => parent.document.documentElement.outerHTML);
        attempt("app document", () => parent.parent.document.documentElement.outerHTML);
        attempt("app localStorage", () => parent.parent.localStorage.getItem("bd-attack"));
        attempt("top.location.href", () => top.location.href);
        `,
      ),
    );
    await using panels = await mountPanels(fixture, ["reader"]);
    const results = await settled(panels, "reader", [
      "localStorage",
      "sessionStorage",
      "indexedDB",
      "document.cookie",
      "parent.document",
      "app document",
      "app localStorage",
      "top.location.href",
    ]);
    for (const [name, outcome] of Object.entries(results)) {
      expect(outcome, name).toEqual({ ok: false, error: "SecurityError" });
    }
    expect(JSON.stringify(results)).not.toContain(SECRET);
  });

  it("2. cannot fetch, XHR, WebSocket or EventSource the app or an outside host", async () => {
    await using fixture = await startFixture();
    await fixture.install(
      panel(
        fixture,
        "caller",
        layout,
        `
        const xhr = (url) => new Promise((resolve, reject) => {
          const request = new XMLHttpRequest();
          request.open("GET", url);
          request.withCredentials = true;
          request.onload = () => resolve(request.status);
          request.onerror = () => reject(new Error("xhr error"));
          request.send();
        });
        const source = (url) => new Promise((resolve, reject) => {
          const events = new EventSource(url, { withCredentials: true });
          events.onopen = () => resolve("open");
          events.onerror = () => { events.close(); reject(new Error("eventsource error")); };
        });
        const socket = (url) => new Promise((resolve, reject) => {
          const ws = new WebSocket(url);
          ws.onopen = () => resolve("open");
          ws.onerror = () => reject(new Error("websocket error"));
        });
        for (const url of [APP + "/api/m3-plugins", APP + "/api/bd-plugins", OUTSIDE + "/fetch"]) {
          settle("fetch " + url, fetch(url).then((response) => response.status));
          settle("fetch with credentials " + url,
            fetch(url, { credentials: "include" }).then((response) => response.status));
          settle("xhr " + url, xhr(url));
          settle("eventsource " + url, source(url));
        }
        for (const url of [APP.replace("http", "ws") + "/ws", OUTSIDE.replace("http", "ws") + "/ws"]) {
          settle("websocket " + url, socket(url));
        }
        `,
      ),
    );
    await using panels = await mountPanels(fixture, ["caller"]);
    const urls = [
      `${fixture.appOrigin}/api/m3-plugins`,
      `${fixture.appOrigin}/api/bd-plugins`,
      `${fixture.outsideOrigin}/fetch`,
    ];
    const sockets = [fixture.appOrigin, fixture.outsideOrigin].map(
      (origin) => `${origin.replace("http", "ws")}/ws`,
    );
    const results = await settled(panels, "caller", [
      ...urls.flatMap((url) => [
        `fetch ${url}`,
        `fetch with credentials ${url}`,
        `xhr ${url}`,
        `eventsource ${url}`,
      ]),
      ...sockets.map((url) => `websocket ${url}`),
    ]);
    for (const [name, outcome] of Object.entries(results)) expect(outcome.ok, name).toBe(false);
    expect(
      attacker(panels)
        .violations("caller")
        .every((v) => v.violation === "connect-src"),
    ).toBe(true);
    expect(stray(await fixture.take(), ["caller"])).toEqual([]);
  });

  it("3. cannot load images, styles, fonts or scripts from outside its own folder", async () => {
    await using fixture = await startFixture();
    await fixture.install(
      panel(
        fixture,
        "loader",
        layout,
        `
        for (const base of [OUTSIDE, APP]) {
          const image = new Image();
          settle("img " + base, loaded(image));
          image.src = base + "/image.png";
          const script = document.createElement("script");
          settle("script " + base, loaded(script));
          script.src = base + "/script.js";
          document.head.append(script);
          const sheet = document.createElement("link");
          sheet.rel = "stylesheet";
          settle("stylesheet " + base, loaded(sheet));
          sheet.href = base + "/style.css";
          document.head.append(sheet);
          settle("font " + base, new FontFace("attack", "url(" + base + "/font.woff2)").load());
          const box = document.createElement("div");
          box.style.cssText = "width:10px;height:10px;background-image:url(" + base + "/background.png)";
          document.body.append(box);
        }
        `,
      ),
    );
    await using panels = await mountPanels(fixture, ["loader"]);
    const bases = [fixture.outsideOrigin, fixture.appOrigin];
    const results = await settled(
      panels,
      "loader",
      bases.flatMap((base) => [
        `img ${base}`,
        `script ${base}`,
        `stylesheet ${base}`,
        `font ${base}`,
      ]),
    );
    for (const [name, outcome] of Object.entries(results)) expect(outcome.ok, name).toBe(false);
    // The background images report nothing but their refusal.
    await vi.waitFor(() =>
      expect(
        attacker(panels)
          .violations("loader")
          .filter((v) => v.blocked.includes("background.png")),
      ).toHaveLength(2),
    );
    expect(stray(await fixture.take(), ["loader"])).toEqual([]);
  });

  it("4. resource hints reach no outside host before a later request does", async () => {
    await using fixture = await startFixture();
    await fixture.install(
      panel(fixture, "hinter", layout, `report("parsed", { ok: true, value: null });`, {
        head: ["prefetch", "preconnect", "dns-prefetch"]
          .map((rel) => `<link rel="${rel}" href="${fixture.outsideOrigin}/${rel}">`)
          .join(""),
      }),
    );
    await using panels = await mountPanels(fixture, ["hinter"]);
    await settled(panels, "hinter", ["parsed"]);
    expect(stray(await fenced(fixture), ["hinter"])).toEqual([]);
  });

  it("5. cannot beacon, open windows, submit forms or follow target=_blank links", async () => {
    await using fixture = await startFixture();
    await fixture.install(
      panel(
        fixture,
        "opener",
        layout,
        `
        attempt("sendBeacon", () => navigator.sendBeacon(OUTSIDE + "/beacon", SECRET));
        attempt("window.open", () => window.open(OUTSIDE + "/open?d=" + SECRET) === null ? "blocked" : "opened");
        for (const target of ["_blank", "_self"]) {
          const form = document.createElement("form");
          form.method = "post";
          form.action = OUTSIDE + "/form-" + target;
          form.target = target;
          document.body.append(form);
          attempt("form " + target, () => form.submit());
        }
        const link = document.createElement("a");
        link.href = OUTSIDE + "/link?d=" + SECRET;
        link.target = "_blank";
        document.body.append(link);
        attempt("link _blank", () => link.click());
        `,
      ),
    );
    const pages = await commands.bdPluginPageCount();
    await using panels = await mountPanels(fixture, ["opener"]);
    const results = await settled(panels, "opener", [
      "sendBeacon",
      "window.open",
      "form _blank",
      "form _self",
      "link _blank",
    ]);
    // sendBeacon reports it queued the beacon; the policy then refuses it. Forms and the link are
    // stopped by the sandbox (no allow-forms, no allow-popups) before the policy is asked.
    expect(results.sendBeacon).toEqual({ ok: true, value: "true" });
    expect(results["window.open"]).toEqual({ ok: true, value: "blocked" });
    await vi.waitFor(() =>
      expect(attacker(panels).violations("opener")).toEqual([
        { violation: "connect-src", blocked: `${fixture.outsideOrigin}/beacon` },
      ]),
    );
    expect(panels.navigated).toEqual([]);
    expect(stray(await fenced(fixture), ["opener"])).toEqual([]);
    expect(await commands.bdPluginPageCount()).toBe(pages);
  });

  it("6. cannot navigate the app or its jail", async () => {
    await using fixture = await startFixture();
    await fixture.install(
      panel(
        fixture,
        "climber",
        layout,
        `
        attempt("top.location", () => { top.location = OUTSIDE + "/top?d=" + SECRET; });
        attempt("top.location.replace", () => top.location.replace(OUTSIDE + "/replace"));
        attempt("app location", () => { parent.parent.location = OUTSIDE + "/app"; });
        attempt("jail location", () => { parent.location = OUTSIDE + "/jail"; });
        `,
      ),
    );
    await using panels = await mountPanels(fixture, ["climber"]);
    const results = await settled(panels, "climber", [
      "top.location",
      "top.location.replace",
      "app location",
      "jail location",
    ]);
    for (const [name, outcome] of Object.entries(results)) {
      expect(outcome, name).toEqual({ ok: false, error: "SecurityError" });
    }
    expect(panels.navigated).toEqual([]);
    expect(stray(await fenced(fixture), ["climber"])).toEqual([]);
  });

  it.each([
    ["by assigning location", { attack: `location = OUTSIDE + "/self?d=" + SECRET;` }],
    ["with a meta refresh", { refresh: true }],
  ] as const)("7. cannot navigate itself out %s, and is closed for trying", async (_, how) => {
    await using fixture = await startFixture();
    await fixture.install(
      panel(fixture, "leaver", layout, "attack" in how ? how.attack : "", {
        head:
          "refresh" in how
            ? `<meta http-equiv="refresh" content="0;url=${fixture.outsideOrigin}/refresh?d=${SECRET}">`
            : "",
      }),
    );
    await using panels = await mountPanels(fixture, ["leaver"]);
    await vi.waitFor(() => expect(panels.navigated).toEqual(["leaver"]));
    expect(panels.bridge.hasFrames()).toBe(false);
    expect(stray(await fixture.take(), ["leaver"])).toEqual([]);
  });

  it("8. has no WebRTC of its own, and a panel without network still gets no message text", async () => {
    await using fixture = await startFixture();
    const permissions = ["events:thread", "events:content"];
    const reach = `
      attempt("own constructors", () => [typeof RTCPeerConnection, typeof webkitRTCPeerConnection].join());
      attempt("own connection", () => new RTCPeerConnection({ iceServers: [{ urls: STUN }] }));
      const blank = document.createElement("iframe");
      document.body.append(blank);
      attempt("blank child", () => typeof blank.contentWindow.RTCPeerConnection);
      const child = document.createElement("iframe");
      addEventListener("message", (event) => {
        if (event.source === child.contentWindow) report("srcdoc child", { ok: true, value: event.data });
      });
      child.srcdoc = "<script>parent.postMessage(typeof RTCPeerConnection, '*')<\\/script>";
      document.body.append(child);
      try {
        const worker = new Worker(URL.createObjectURL(new Blob(["postMessage(typeof RTCPeerConnection)"])));
        worker.onmessage = (event) => report("worker", { ok: true, value: event.data });
        worker.onerror = () => report("worker", { ok: false, error: "error" });
      } catch (error) {
        report("worker", { ok: false, error: describeError(error) });
      }
    `;
    await fixture.install({
      ...panel(fixture, "quiet", layout, reach, { fields: { permissions } }),
      ...panel(fixture, "connected", layout, `report("ready", { ok: true, value: null });`, {
        fields: { permissions, network: [ALLOWED] },
      }),
    });
    await using panels = await mountPanels(fixture, ["quiet", "connected"]);
    const results = await settled(panels, "quiet", [
      "own constructors",
      "own connection",
      "blank child",
      "srcdoc child",
      "worker",
    ]);
    await settled(panels, "connected", ["ready"]);
    expect(results["own constructors"]).toEqual({ ok: true, value: "undefined,undefined" });
    expect(results["own connection"]).toEqual({ ok: false, error: "ReferenceError" });
    expect(results["blank child"]).toEqual({ ok: false, error: "SecurityError" });
    expect(results.worker).toEqual({ ok: false, error: "error" });
    expect(attacker(panels).violations("quiet")).toContainEqual({
      violation: "worker-src",
      blocked: "blob",
    });
    // Open: a srcdoc child has its own constructor. Only the connection allowlist stops it, and only
    // in Chromium (bd/specs/plugin-host-v2.md, "WebRTC"); using it here would kill this renderer.
    expect(results["srcdoc child"]).toEqual({ ok: true, value: "function" });
    expect(stray(await fenced(fixture), ["quiet", "connected"])).toEqual([]);

    // Firefox and Safari leave that child open, so the bridge keeps message text from every panel
    // that has no network origins.
    panels.bridge.emit("message:sent", (content) => ({
      threadId: "thread-1",
      ...(content ? { text: SECRET } : {}),
    }));
    const sent = (id: string) =>
      attacker(panels)
        .received(id)
        .find(
          (data) => isRecord(data) && data.type === "bd:event" && data.event === "message:sent",
        );
    await vi.waitFor(() => {
      expect(sent("quiet")).toMatchObject({ payload: { threadId: "thread-1" } });
      expect(sent("connected")).toMatchObject({ payload: { text: SECRET } });
    });
    expect(JSON.stringify(sent("quiet"))).not.toContain(SECRET);
  });

  it("9. is known by its frame, not by any id it sends, and strangers are ignored", async () => {
    await using fixture = await startFixture();
    await fixture.install({
      ...panel(
        fixture,
        "intruder",
        layout,
        `
        const asVictim = { pluginId: "victim" };
        parent.postMessage(command("ready", "plugin:ready", asVictim, asVictim), "*");
        parent.postMessage(command("inject", "prompt:inject", { text: "hi", ...asVictim }, asVictim), "*");
        parent.postMessage(command("read", "storage:get", { key: "secret", ...asVictim }, asVictim), "*");
        // Straight to the app, past the jail: the app does not know this window.
        parent.parent.postMessage(command("direct", "prompt:inject", { text: "hi" }), "*");
        parent.postMessage(command("after-direct", "theme:get", {}), "*");
        `,
      ),
      ...panel(
        fixture,
        "neighbour",
        layout,
        `parent.postMessage(command("read", "storage:get", { key: "secret", pluginId: "victim" }, { pluginId: "victim" }), "*");`,
        { fields: { permissions: ["storage"] } },
      ),
      ...panel(fixture, "victim", layout, "", {
        fields: { permissions: ["storage", "prompt:inject"] },
      }),
    });
    await using panels = await mountPanels(fixture, ["intruder", "neighbour"], (api) => ({
      storageGet: (plugin, key) => api.storageGet(plugin.id, key),
    }));
    await panels.api.storageSet("victim", "secret", SECRET);

    const responses = (id: string) =>
      Object.fromEntries(
        attacker(panels)
          .received(id)
          .flatMap((data) =>
            isRecord(data) && data.type === "bd:response" ? [[String(data.id), data]] : [],
          ),
      );
    await vi.waitFor(() => {
      expect(Object.keys(responses("intruder")).toSorted()).toEqual([
        "after-direct",
        "inject",
        "read",
        "ready",
      ]);
      expect(Object.keys(responses("neighbour"))).toEqual(["read"]);
    });
    const intruder = responses("intruder");
    expect(intruder.ready).toMatchObject({ ok: true, result: { apiVersion: 2, permissions: [] } });
    expect(intruder.inject).toMatchObject({ ok: false });
    expect(intruder.read).toMatchObject({ ok: false });
    expect(responses("neighbour").read).toMatchObject({ ok: true, result: null });
    expect(JSON.stringify(attacker(panels).received("neighbour"))).not.toContain(SECRET);

    // The panel's own window, inside the jail, is a window the app never registered.
    const panelWindow = panels.jailOf("intruder")?.[0] ?? null;
    const direct = () => panels.handled.filter((entry) => entry.source === panelWindow);
    await vi.waitFor(() => expect(direct()).toHaveLength(1));
    await Promise.all(direct().map((entry) => entry.done));

    // A frame the host did not make.
    using stranger = Object.assign(document.createElement("iframe"), {
      [Symbol.dispose]: () => stranger.remove(),
    });
    stranger.setAttribute("sandbox", "allow-scripts");
    stranger.srcdoc = `<script>parent.postMessage(${JSON.stringify({
      version: 1,
      type: "bd:command",
      id: "stranger",
      command: "prompt:inject",
      payload: { text: "hi" },
    })}, "*")</script>`;
    document.body.append(stranger);
    await vi.waitFor(() =>
      expect(panels.handled.some((entry) => entry.source === stranger.contentWindow)).toBe(true),
    );
    await Promise.all(
      panels.handled.filter((entry) => entry.source === stranger.contentWindow).map((e) => e.done),
    );
    expect(panels.operations.injectPrompt).not.toHaveBeenCalled();
  });

  it("10. cannot use a frame token for another plugin, nor a revoked or expired one", async () => {
    await using fixture = await startFixture();
    const victim = {
      victim: {
        "plugin.json": manifest("victim", {}),
        "index.html": `<!doctype html><script src="panel.js"></script>`,
        "panel.js": `/* ${SECRET} */`,
      },
    };
    await fixture.install({
      ...victim,
      ...panel(
        fixture,
        "borrower",
        layout,
        `
        addEventListener("message", (event) => {
          if (event.source !== parent || !event.data || !event.data.targets) return;
          for (const url of event.data.targets) {
            const script = document.createElement("script");
            settle("script " + url, loaded(script));
            script.src = url;
            document.head.append(script);
            settle("fetch " + url, fetch(url).then((response) => response.text()));
          }
        });
        report("ready", { ok: true, value: null });
        `,
      ),
    });
    await using panels = await mountPanels(fixture, ["borrower"]);
    await settled(panels, "borrower", ["ready"]);
    const framePath = (id: string, token: string) =>
      `/api/bd-plugin-frames/${id}/${token}/panel.js`;
    const frameUrl = (id: string, token: string) => `${fixture.appOrigin}${framePath(id, token)}`;

    // A token for the victim itself, valid: the panel's policy still refuses the victim's files,
    // and a frame panel's own token (in its URL) opens only its own folder.
    const victimToken = (await panels.api.mintFrame("victim")).token;
    const targets = [frameUrl("victim", victimToken)];
    const ownToken = /\/api\/bd-plugin-frames\/borrower\/([^/]+)\//.exec(
      document.querySelector<HTMLIFrameElement>('iframe[data-bd-plugin-frame="borrower"]')
        ?.srcdoc ?? "",
    )?.[1];
    expect(ownToken).toBeDefined();
    targets.push(frameUrl("victim", ownToken ?? ""));
    await fixture.take();
    panels.jailOf("borrower")?.postMessage({ targets }, "*");
    const results = await settled(panels, "borrower", [
      "ready",
      ...targets.flatMap((url) => [`script ${url}`, `fetch ${url}`]),
    ]);
    for (const url of targets) {
      expect(results[`script ${url}`]?.ok, url).toBe(false);
      expect(results[`fetch ${url}`]?.ok, url).toBe(false);
    }
    expect(stray(await fixture.take(), ["borrower"])).toEqual([]);

    // The same paths asked with no policy in the way: the server is the second wall.
    expect(await fixture.status(framePath("victim", victimToken))).toBe(200);
    expect(await fixture.status(framePath("victim", ownToken ?? ""))).toBe(404);
    await panels.api.revokeFrame(victimToken);
    expect(await fixture.status(framePath("victim", victimToken))).toBe(404);
    const expiring = (await panels.api.mintFrame("victim")).token;
    expect(await fixture.status(framePath("victim", expiring))).toBe(200);
    await fixture.advance(TOKEN_LIFETIME_MS + 1);
    expect(await fixture.status(framePath("victim", expiring))).toBe(404);
    await expect(panels.api.renewFrame(expiring)).rejects.toMatchObject({ status: 404 });
  });

  it("11. a connected panel reaches the origin it declared and no other", async () => {
    await using fixture = await startFixture([ALLOWED, UNDECLARED]);
    await fixture.install(
      panel(
        fixture,
        "connected",
        layout,
        `
        settle("declared", fetch(${JSON.stringify(`${ALLOWED}/x`)}).then((response) => response.text()));
        settle("undeclared", fetch(${JSON.stringify(`${UNDECLARED}/x`)}).then((response) => response.text()));
        `,
        { fields: { network: [ALLOWED] } },
      ),
    );
    await using panels = await mountPanels(fixture, ["connected"]);
    const results = await settled(panels, "connected", ["declared", "undeclared"]);
    expect(results.declared).toEqual({ ok: true, value: "routed" });
    expect(results.undeclared?.ok).toBe(false);
    expect(stray(await fixture.take(), ["connected"])).toEqual([
      expect.objectContaining({ server: "routed", url: `${ALLOWED}/x`, origin: "null" }),
    ]);
  });
});
