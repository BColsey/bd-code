import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { reviewedSkillText } from "../skillCheck.ts";
import { BDCODE_TOOL_INCLUDE, type KitArgs, MARKER_FILE, profilePath } from "./plan.ts";
import { hermesEnv, run } from "./run.ts";

/**
 * A stand-in for `hermes` that records every call and keeps settings per profile under a temporary
 * HERMES_HOME. It follows what Hermes 0.23.2's help and source say: `config get` prints one line of
 * JSON or exits 1, `profile create` makes `<home>/profiles/<name>`, and `mcp add` needs a terminal.
 */
const FAKE = `#!/usr/bin/env node
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_HERMES_LOG, JSON.stringify({ argv: args, home: process.env.HERMES_HOME, tui: process.env.HERMES_TUI_GATEWAY_URL ?? null }) + "\\n");
const profile = args[0] === "-p" ? args[1] : rest0(args)[1] === "create" ? rest0(args)[2] : null;
function rest0(a) { return a[0] === "-p" ? a.slice(2) : a; }
const rest = rest0(args);
const dir = profile === null ? null : join(process.env.HERMES_HOME, "profiles", profile);
const file = () => join(dir, "fake-config.json");
const load = () => (dir && existsSync(file()) ? JSON.parse(readFileSync(file(), "utf8")) : {});
const get = (config, key) => key.split(".").reduce((node, part) => node?.[part], config);
const set = (config, key, value) => {
  const parts = key.split(".");
  let node = config;
  for (const part of parts.slice(0, -1)) node = node[part] ??= {};
  node[parts.at(-1)] = value;
  return config;
};
if (rest[0] === "--version") { console.log("Hermes Agent v0.0.0-fake"); process.exit(0); }
if (rest[0] === "profile" && rest[1] === "create") {
  if (existsSync(dir)) { console.error("exists"); process.exit(1); }
  mkdirSync(dir, { recursive: true }); console.log("created"); process.exit(0);
}
if (rest[0] === "config" && rest[1] === "set") {
  let value = rest[3];
  try { value = JSON.parse(value); } catch {}
  writeFileSync(file(), JSON.stringify(set(load(), rest[2], value)));
  console.log("✓ Set"); process.exit(0);
}
if (rest[0] === "config" && rest[1] === "get") {
  const value = get(load(), rest[2]);
  if (value === undefined) { console.error("Config key not set: " + rest[2]); process.exit(1); }
  console.log(JSON.stringify(value)); process.exit(0);
}
if (rest[0] === "mcp" && rest[1] === "add") {
  if (process.env.FAKE_HERMES_INTERACTIVE !== "1") { console.error("needs a terminal"); process.exit(2); }
  writeFileSync(file(), JSON.stringify(set(load(), "mcp_servers." + rest[2], { url: rest[rest.indexOf("--url") + 1], auth: rest[rest.indexOf("--auth") + 1] })));
  console.log("saved"); process.exit(0);
}
console.error("fake hermes: unexpected " + JSON.stringify(args)); process.exit(3);
`;

interface Call {
  readonly argv: ReadonlyArray<string>;
  readonly home: string;
  readonly tui: string | null;
}

type Config = Record<string, unknown>;

const systemPath = process.env.PATH ?? "";

it.layer(NodeServices.layer)("the set-up kit", (it) => {
  it.effect(
    "dry run changes nothing; --apply issues the expected calls and stops where it cannot confirm",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "bd-kit-" });
        const bin = path.join(root, "bin");
        const home = path.join(root, "hermes-home");
        const log = path.join(root, "calls.log");
        yield* fs.makeDirectory(bin);
        yield* fs.makeDirectory(home);
        yield* fs.writeFileString(log, "");
        yield* fs.writeFileString(path.join(bin, "hermes"), FAKE, { mode: 0o755 });
        // The real home is never read: every path is a temporary folder and the base env is ours.
        const env = {
          PATH: `${bin}:${systemPath}`,
          FAKE_HERMES_LOG: log,
          HOME: root,
          HERMES_TUI_GATEWAY_URL: "http://127.0.0.1:9/",
          HERMES_HOME: "/nowhere",
        };
        const terminal = { ...env, FAKE_HERMES_INTERACTIVE: "1" };
        const args: KitArgs = {
          profile: "bdcode",
          hermesHome: home,
          bdcodeAddress: "http://10.0.0.218:3773/",
          hermes: "hermes",
          stage: "all",
          allowPlainHttp: true,
        };
        const profileDir = profilePath(home, "bdcode");
        const calls = Effect.gen(function* () {
          const text = yield* fs.readFileString(log);
          return text
            .split("\n")
            .filter((line) => line !== "")
            .map((line) => JSON.parse(line) as Call);
        });
        const argvs = Effect.map(calls, (list) => list.map((call) => call.argv.join(" ")));
        const config = Effect.gen(function* () {
          const text = yield* fs
            .readFileString(path.join(profileDir, "fake-config.json"))
            .pipe(Effect.orElseSucceed(() => "{}"));
          return JSON.parse(text) as Config;
        });
        const stageA = [
          "--version",
          "profile create bdcode --no-skills --no-alias",
          `-p bdcode config set platform_toolsets.acp ${JSON.stringify(["skills", "memory", "no_mcp"])}`,
          "-p bdcode config get platform_toolsets.acp --json",
          `-p bdcode config set skills.auto_load ${JSON.stringify(["bd-coordinator"])}`,
          "-p bdcode config get skills.auto_load --json",
          "-p bdcode config set skills.write_approval true",
          "-p bdcode config get skills.write_approval --json",
        ];

        // Dry run: the plan is printed, read-only calls only, and the home is untouched.
        const dry = yield* run(args, { apply: false, interactive: false, env });
        assert.isNull(dry.stopped);
        assert.include(dry.lines, "Hermes Agent v0.0.0-fake");
        assert.include(dry.lines, "would run: hermes profile create bdcode --no-skills --no-alias");
        assert.include(dry.lines, `then check: hermes -p bdcode config get platform_toolsets.acp`);
        assert.include(dry.lines, "Executable: hermes");
        assert.include(dry.lines, "Arguments, one per row: -p   bdcode   acp");
        assert.isTrue(dry.lines.some((line) => line.includes(`to "${profileDir}"`)));
        assert.isFalse(yield* fs.exists(path.join(home, "profiles")));
        assert.deepStrictEqual(yield* argvs, ["--version"]);
        assert.isTrue(
          dry.lines.some((line) => line.startsWith("would stop here: MCP events stay off")),
        );

        // Stage A applied: exactly the expected calls, under the temporary home, with no gateway URL.
        yield* fs.writeFileString(log, "");
        const a = yield* run({ ...args, stage: "a" }, { apply: true, interactive: false, env });
        assert.isNull(a.stopped);
        assert.deepStrictEqual(yield* argvs, stageA);
        assert.isTrue((yield* calls).every((call) => call.home === home && call.tui === null));
        assert.isTrue(yield* fs.exists(path.join(profileDir, MARKER_FILE)));
        assert.strictEqual(
          yield* fs.readFileString(path.join(profileDir, "skills", "bd-coordinator", "SKILL.md")),
          reviewedSkillText,
        );
        const settings = yield* config;
        assert.deepStrictEqual((settings["platform_toolsets"] as Config)["acp"], [
          "skills",
          "memory",
          "no_mcp",
        ]);
        const skills = settings["skills"] as Config;
        assert.deepStrictEqual(skills["auto_load"], ["bd-coordinator"]);
        assert.strictEqual(skills["write_approval"], true);

        // Stage B without a terminal: the OAuth step is printed and nothing after it runs.
        yield* fs.writeFileString(log, "");
        const b = yield* run({ ...args, stage: "b" }, { apply: true, interactive: false, env });
        assert.include(b.stopped ?? "", "needs a terminal");
        assert.include(
          b.stopped ?? "",
          "hermes -p bdcode mcp add bdcode --url http://10.0.0.218:3773/mcp --auth oauth",
        );
        assert.deepStrictEqual(yield* argvs, [
          "--version",
          "-p bdcode config get mcp_servers.bdcode.url --json",
          "-p bdcode config get platforms.webhook.extra.public_url --json",
        ]);

        // Stage B with a terminal: the server is added and narrowed, then events stop at the
        // missing HTTPS address. Nothing merges.
        yield* fs.writeFileString(log, "");
        const all = yield* run(args, { apply: true, interactive: true, env: terminal });
        assert.include(all.stopped ?? "", "MCP events stay off");
        // Stage A's settings are set again on the way; the profile itself is not recreated.
        assert.deepStrictEqual(yield* argvs, [
          "--version",
          "-p bdcode config get mcp_servers.bdcode.url --json",
          "-p bdcode config get platforms.webhook.extra.public_url --json",
          ...stageA.slice(2),
          "-p bdcode mcp add bdcode --url http://10.0.0.218:3773/mcp --auth oauth",
          "-p bdcode config get mcp_servers.bdcode.url --json",
          `-p bdcode config set mcp_servers.bdcode.tools.include ${JSON.stringify(BDCODE_TOOL_INCLUDE)}`,
          "-p bdcode config get mcp_servers.bdcode.tools.include --json",
        ]);
        assert.isFalse(BDCODE_TOOL_INCLUDE.includes("pull_request_merge"));
        const mcp = (yield* config)["mcp_servers"] as Config;
        assert.deepStrictEqual(mcp["bdcode"], {
          url: "http://10.0.0.218:3773/mcp",
          auth: "oauth",
          tools: { include: [...BDCODE_TOOL_INCLUDE] },
        });

        // A re-run creates nothing again: the marker says the kit made this profile.
        yield* fs.writeFileString(log, "");
        const again = yield* run({ ...args, stage: "a" }, { apply: true, interactive: false, env });
        assert.isNull(again.stopped);
        assert.isFalse((yield* argvs).some((line) => line.includes("create")));

        // With an HTTPS address in place, the same run turns events on and finishes.
        yield* fs.writeFileString(
          path.join(profileDir, "fake-config.json"),
          JSON.stringify({
            ...(yield* config),
            platforms: { webhook: { extra: { public_url: "https://hermes.example.com" } } },
          }),
        );
        yield* fs.writeFileString(log, "");
        const events = yield* run(
          { ...args, stage: "b" },
          { apply: true, interactive: true, env: terminal },
        );
        assert.isNull(events.stopped);
        assert.deepStrictEqual(yield* argvs, [
          "--version",
          "-p bdcode config get mcp_servers.bdcode.url --json",
          "-p bdcode config get platforms.webhook.extra.public_url --json",
          `-p bdcode config set mcp_servers.bdcode.tools.include ${JSON.stringify(BDCODE_TOOL_INCLUDE)}`,
          "-p bdcode config get mcp_servers.bdcode.tools.include --json",
          "-p bdcode config set mcp_servers.bdcode.events true",
          "-p bdcode config get mcp_servers.bdcode.events --json",
        ]);
        assert.strictEqual(
          ((yield* config)["mcp_servers"] as { bdcode: { events: boolean } }).bdcode.events,
          true,
        );

        // A profile it did not create is refused before anything is written.
        yield* fs.remove(path.join(profileDir, MARKER_FILE));
        yield* fs.writeFileString(log, "");
        const foreign = yield* run(
          { ...args, stage: "a" },
          { apply: true, interactive: false, env },
        );
        assert.include(foreign.stopped ?? "", "this kit did not create it");
        assert.deepStrictEqual(yield* argvs, ["--version"]);
      }).pipe(Effect.scoped),
  );

  it.effect("stage B refuses a plain http address on another host unless allowed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "bd-kit-" });
      const bin = path.join(root, "bin");
      const home = path.join(root, "hermes-home");
      const log = path.join(root, "calls.log");
      yield* fs.makeDirectory(bin);
      yield* fs.makeDirectory(home);
      yield* fs.writeFileString(log, "");
      yield* fs.writeFileString(path.join(bin, "hermes"), FAKE, { mode: 0o755 });
      const env = {
        PATH: `${bin}:${systemPath}`,
        FAKE_HERMES_LOG: log,
        HOME: root,
        FAKE_HERMES_INTERACTIVE: "1",
      };
      const lan: KitArgs = {
        profile: "bdcode",
        hermesHome: home,
        bdcodeAddress: "http://10.0.0.218:3773",
        hermes: "hermes",
        stage: "b",
        allowPlainHttp: false,
      };
      const argvs = Effect.gen(function* () {
        const text = yield* fs.readFileString(log);
        return text
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => {
            return (JSON.parse(line) as Call).argv.join(" ");
          });
      });

      // The dry run says where it stops; --apply stops there before anything is written.
      const dry = yield* run(lan, { apply: false, interactive: true, env });
      assert.isTrue(
        dry.lines.some((line) =>
          line.startsWith("would stop here: BD Code's address is plain http"),
        ),
      );
      yield* fs.writeFileString(log, "");
      const refused = yield* run(lan, { apply: true, interactive: true, env });
      assert.include(refused.stopped ?? "", "plain http on another host");
      assert.deepStrictEqual(yield* argvs, ["--version"]);
      assert.isFalse(yield* fs.exists(path.join(home, "profiles")));

      // Stage A never uses the address.
      const a = yield* run({ ...lan, stage: "a" }, { apply: true, interactive: true, env });
      assert.isNull(a.stopped);

      // Loopback is local: accepted without the flag, and the server is added at that address.
      yield* fs.writeFileString(log, "");
      const local = yield* run(
        { ...lan, bdcodeAddress: "http://localhost:3773" },
        { apply: true, interactive: true, env },
      );
      assert.include(local.stopped ?? "", "MCP events stay off");
      assert.include(
        yield* argvs,
        "-p bdcode mcp add bdcode --url http://localhost:3773/mcp --auth oauth",
      );

      // The opt-in sends the token where the person said.
      const allowed = yield* run(
        { ...lan, allowPlainHttp: true },
        { apply: true, interactive: true, env },
      );
      assert.include(allowed.stopped ?? "", "MCP events stay off");
    }).pipe(Effect.scoped),
  );

  it("sets HERMES_HOME for every call and drops a gateway URL", () => {
    const env = hermesEnv(
      { PATH: "/bin", HERMES_HOME: "/elsewhere", HERMES_TUI_GATEWAY_URL: "http://x" },
      "/home/user/.hermes",
    );
    assert.deepStrictEqual(env, { PATH: "/bin", HERMES_HOME: "/home/user/.hermes" });
  });
});
