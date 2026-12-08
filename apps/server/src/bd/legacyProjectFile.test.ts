import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { ProjectReadFileInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import {
  LEGACY_PROJECT_FILE_NAME,
  readProjectFileString,
  showProjectFile,
  withLegacyProjectFile,
} from "./legacyProjectFile.ts";

const capturedLogs = () => {
  const messages: string[] = [];
  const layer = Logger.layer([Logger.make(({ message }) => void messages.push(String(message)))], {
    mergeWithExisting: false,
  });
  return { messages, layer };
};

const projectDir = Effect.fn("projectDir")(function* (files: Record<string, string>) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "bd-legacy-project-file-" });
  for (const [name, contents] of Object.entries(files)) {
    yield* fileSystem.writeFileString(path.join(dir, name), contents);
  }
  return dir;
});

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(T3ProjectFileLoader.layer),
  Layer.provideMerge(NodeServices.layer),
);

it.layer(layerTest)("legacy project file", (it) => {
  it.effect("reads bdcode.json when a project has it, whatever else is there", () => {
    const logs = capturedLogs();
    return Effect.gen(function* () {
      const dir = yield* projectDir({
        "bdcode.json": JSON.stringify({ defaultThreadEnvMode: "worktree" }),
        [LEGACY_PROJECT_FILE_NAME]: JSON.stringify({ defaultThreadEnvMode: "local" }),
      });
      const loaded = yield* (yield* T3ProjectFileLoader.T3ProjectFileLoader).load(dir);
      expect(Option.getOrThrow(loaded).defaultThreadEnvMode).toBe("worktree");
      expect(logs.messages).toEqual([]);
    }).pipe(Effect.provide(logs.layer));
  });

  it.effect(
    "reads the legacy file when bdcode.json is absent, says so once, writes nothing",
    () => {
      const logs = capturedLogs();
      return Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const legacy = JSON.stringify({ defaultThreadEnvMode: "worktree" });
        const dir = yield* projectDir({ [LEGACY_PROJECT_FILE_NAME]: legacy });
        const loader = yield* T3ProjectFileLoader.T3ProjectFileLoader;

        expect(Option.getOrThrow(yield* loader.load(dir)).defaultThreadEnvMode).toBe("worktree");
        yield* loader.load(dir);

        expect(logs.messages).toHaveLength(1);
        expect(logs.messages[0]).toContain(LEGACY_PROJECT_FILE_NAME);
        expect((yield* fileSystem.readDirectory(dir)).toSorted()).toEqual([
          LEGACY_PROJECT_FILE_NAME,
        ]);
        expect(yield* fileSystem.readFileString(`${dir}/${LEGACY_PROJECT_FILE_NAME}`)).toBe(legacy);
      }).pipe(Effect.provide(logs.layer));
    },
  );

  it.effect("fails as a missing bdcode.json when neither file exists", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const dir = yield* projectDir({});
      const error = yield* readProjectFileString(fileSystem, `${dir}/bdcode.json`).pipe(
        Effect.flip,
      );
      expect(error.reason._tag).toBe("NotFound");
      expect(error.message).toContain("bdcode.json");
    }),
  );
});

describe("showProjectFile", () => {
  const shown = (files: Record<string, string>) => (name: string) =>
    Effect.succeed(
      files[name] === undefined
        ? { exitCode: 128, stdout: "" }
        : { exitCode: 0, stdout: files[name] },
    );

  it.effect("shows bdcode.json from the ref, or the legacy file when the ref has only that", () =>
    Effect.gen(function* () {
      const both = { "bdcode.json": "new", [LEGACY_PROJECT_FILE_NAME]: "old" };
      expect((yield* showProjectFile("HEAD", shown(both))).stdout).toBe("new");
      const legacyOnly = { [LEGACY_PROJECT_FILE_NAME]: "old" };
      expect((yield* showProjectFile("HEAD", shown(legacyOnly))).stdout).toBe("old");
      expect((yield* showProjectFile("HEAD", shown({}))).exitCode).toBe(128);
    }),
  );
});

describe("withLegacyProjectFile", () => {
  const readFrom = (files: Record<string, string>) => (input: ProjectReadFileInput) => {
    const contents = files[input.relativePath];
    return Effect.succeed(
      contents === undefined
        ? {
            relativePath: input.relativePath,
            contents: "",
            byteLength: 0,
            truncated: false,
            exists: false,
          }
        : {
            relativePath: input.relativePath,
            contents,
            byteLength: contents.length,
            truncated: false,
            exists: true,
          },
    );
  };

  it.effect("answers a client's read of an absent bdcode.json with the legacy file", () =>
    Effect.gen(function* () {
      const read = withLegacyProjectFile(readFrom({ [LEGACY_PROJECT_FILE_NAME]: "{}" }));
      const result = yield* read({ cwd: "/repo", relativePath: "bdcode.json", allowMissing: true });
      expect(result).toMatchObject({ relativePath: "bdcode.json", contents: "{}", exists: true });

      const other = yield* read({ cwd: "/repo", relativePath: "other.json", allowMissing: true });
      expect(other.exists).toBe(false);
    }),
  );

  it.effect("leaves a client's read alone when bdcode.json exists or neither does", () =>
    Effect.gen(function* () {
      const both = withLegacyProjectFile(
        readFrom({ "bdcode.json": "new", [LEGACY_PROJECT_FILE_NAME]: "old" }),
      );
      expect(
        (yield* both({ cwd: "/repo", relativePath: "bdcode.json", allowMissing: true })).contents,
      ).toBe("new");
      const none = withLegacyProjectFile(readFrom({}));
      expect(
        (yield* none({ cwd: "/repo", relativePath: "bdcode.json", allowMissing: true })).exists,
      ).toBe(false);
    }),
  );
});
