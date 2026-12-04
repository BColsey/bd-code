// @effect-diagnostics nodeBuiltinImport:off -- the comparison reads PRIVACY.md and the allow-list from disk.
import { assert, describe, it } from "@effect/vitest";
import * as NodeFS from "node:fs";

import {
  AllowList,
  SETTING_NAME,
  allowedHosts,
  settingLabel,
  userConfiguredEntries,
} from "./analyze.ts";

const allowList = AllowList.make(
  JSON.parse(NodeFS.readFileSync(new URL("./allow-list.json", import.meta.url), "utf8")),
);
const privacy = NodeFS.readFileSync(new URL("../../PRIVACY.md", import.meta.url), "utf8");

/** The rows of the first table under the heading the egress test owns. */
const privacyRows = (): ReadonlyArray<{ host: string; trigger: string; setting: string }> => {
  const section = privacy
    .split(/^## /m)
    .find((part) => part.startsWith("Hosts the egress test covers"));
  assert.isDefined(section, "PRIVACY.md has no section for the hosts the egress test covers");
  const cells = (line: string) =>
    line
      .trim()
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim().replaceAll("`", ""));
  return section
    .split("\n")
    .filter((line) => line.trim().startsWith("|"))
    .slice(2)
    .map((line) => {
      const [host, trigger, setting] = cells(line);
      return { host: host ?? "", trigger: trigger ?? "", setting: setting ?? "" };
    });
};

/** The rows of the table under "Hosts you configure": request, trigger, setting. */
const userConfiguredRows = (): ReadonlyArray<{
  request: string;
  trigger: string;
  setting: string;
}> => {
  const section = privacy.split(/^## /m).find((part) => part.startsWith("Hosts you configure"));
  assert.isDefined(section, "PRIVACY.md has no section for the hosts the user configures");
  const cells = (line: string) =>
    line
      .trim()
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim().replaceAll("`", ""));
  return section
    .split("\n")
    .filter((line) => line.trim().startsWith("|"))
    .slice(2)
    .map((line) => {
      const [request, trigger, setting] = cells(line);
      return { request: request ?? "", trigger: trigger ?? "", setting: setting ?? "" };
    });
};

const SETTING_LABEL = "traceExportReceiver";

describe("allow-list and PRIVACY.md", () => {
  it("names each entry's setting as the setting itself, or none", () => {
    assert.strictEqual(settingLabel(null), "None");
    assert.strictEqual(settingLabel(SETTING_NAME), "Provider update checks");
    for (const entry of allowList.entries) assert.include(entry.host, ".");
  });

  it("every allow-list entry has a PRIVACY.md row with the same host, trigger and setting", () => {
    const rows = privacyRows();
    for (const entry of allowList.entries) {
      const row = rows.find((candidate) => candidate.host === entry.host);
      assert.isDefined(
        row,
        `PRIVACY.md has no row for ${entry.host}; add one under "Hosts the egress test covers"`,
      );
      assert.strictEqual(row?.trigger, entry.trigger, entry.host);
      assert.strictEqual(row?.setting, settingLabel(entry.setting), entry.host);
    }
  });

  it("every PRIVACY.md row that names a host has an entry", () => {
    for (const row of privacyRows()) {
      assert.isFalse(row.host === "", `a row with no host: ${row.trigger}`);
      assert.isDefined(
        allowList.entries.find((entry) => entry.host === row.host),
        `${row.host} is in PRIVACY.md but not in allow-list.json`,
      );
    }
  });

  it("every user-configured request has a PRIVACY.md row naming its setting and trigger, and every row an entry", () => {
    const entries = userConfiguredEntries(allowList);
    assert.isAbove(entries.length, 0);
    const rows = userConfiguredRows();
    assert.strictEqual(rows.length, entries.length);
    for (const entry of entries) {
      const row = rows.find((candidate) => candidate.setting.includes(SETTING_LABEL));
      assert.isDefined(
        row,
        `PRIVACY.md has no row for ${entry.setting} under "Hosts you configure"`,
      );
      assert.strictEqual(row?.trigger, entry.trigger, entry.setting);
    }
  });

  it("a user-configured host is never allowed in the scripted session", () => {
    for (const entry of userConfiguredEntries(allowList)) {
      assert.notInclude([...allowedHosts(allowList, "on")], entry.setting);
      assert.notProperty(entry, "host");
    }
  });

  it("allows every entry with the setting on, and only the ungated ones with it off", () => {
    const hosts = new Set(allowList.entries.map((entry) => entry.host));
    assert.deepStrictEqual([...allowedHosts(allowList, "on")].toSorted(), [...hosts].toSorted());
    assert.deepStrictEqual(
      [...allowedHosts(allowList, "off")].toSorted(),
      allowList.entries.filter((entry) => entry.setting === null).map((entry) => entry.host),
    );
  });
});
