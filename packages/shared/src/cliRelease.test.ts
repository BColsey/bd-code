// @effect-diagnostics nodeBuiltinImport:off -- reads this module's own source to prove it names no host.
import * as NodeFS from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import * as cliRelease from "./cliRelease.ts";

const { cliArchiveFileName, cliArchivePlatformKey, cliArchiveTarCommand, parseChecksums } =
  cliRelease;

describe("cliRelease", () => {
  it("parses sha256sum output including binary-mode markers", () => {
    const checksums = parseChecksums(
      [
        `${"a".repeat(64)}  bdcode-1.2.3-linux-x64.tar.gz`,
        `${"B".repeat(64)} *bdcode-1.2.3-win32-x64.zip`,
        "not a checksum line",
        "",
      ].join("\n"),
    );
    expect(checksums.get("bdcode-1.2.3-linux-x64.tar.gz")).toBe("a".repeat(64));
    expect(checksums.get("bdcode-1.2.3-win32-x64.zip")).toBe("b".repeat(64));
    expect(checksums.size).toBe(2);
  });

  it("extracts with the System32 bsdtar on Windows and plain tar elsewhere", () => {
    expect(cliArchiveTarCommand("linux", {})).toBe("tar");
    expect(cliArchiveTarCommand("win32", { SystemRoot: "D:\\Win" })).toBe(
      "D:\\Win\\System32\\tar.exe",
    );
    expect(cliArchiveTarCommand("win32", {})).toBe("C:\\Windows\\System32\\tar.exe");
  });

  it("names an archive without naming a host (bd/adr/0009)", () => {
    expect(cliArchivePlatformKey("linux", "x64")).toBe("linux-x64");
    expect(cliArchivePlatformKey("darwin", "x64")).toBeUndefined();
    expect(cliArchiveFileName("1.2.3", "linux-x64")).toBe("bdcode-1.2.3-linux-x64.tar.gz");
    expect(cliArchiveFileName("1.2.3", "win32-arm64")).toBe("bdcode-1.2.3-win32-arm64.zip");
  });

  it("exports no address a program could be downloaded from", () => {
    const source = NodeFS.readFileSync(new URL("./cliRelease.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/https?:\/\//);
    expect(source).not.toMatch(/github|npmjs|releases\/download/i);
    expect(Object.keys(cliRelease)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/Url|Repository|ReleaseIndex|Env$/i)]),
    );
  });
});
