// @effect-diagnostics nodeBuiltinImport:off -- the comparison reads PRIVACY.md and the allow-list from disk.
import { assert, describe, it } from "@effect/vitest";
import * as NodeFS from "node:fs";

import {
  AllowList,
  SETTING_LABELS,
  SETTING_NAMES,
  allowedHosts,
  userActionEntries,
  settingLabel,
  settingsOn,
  userConfiguredEntries,
  type Setting,
} from "./analyze.ts";
import * as Schema from "effect/Schema";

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

/** The rows of the table under "Requests a person starts": request, trigger. */
const userActionRows = (): ReadonlyArray<{ request: string; trigger: string }> => {
  const section = privacy
    .split(/^## /m)
    .find((part) => part.startsWith("Requests a person starts"));
  assert.isDefined(section, "PRIVACY.md has no section for the requests a person starts");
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
      const [request, trigger] = cells(line);
      return { request: request ?? "", trigger: trigger ?? "" };
    });
};

/** Every state a session can run in: every setting off, or one of them on. */
const EVERY_STATE: ReadonlyArray<Setting> = ["off", ...SETTING_NAMES];
const isAllowList = Schema.is(AllowList);

describe("allow-list and PRIVACY.md", () => {
  it("names each entry's setting as the setting itself, or none", () => {
    assert.strictEqual(settingLabel(null), "None");
    assert.strictEqual(settingLabel("enableNothing"), "enableNothing");
    for (const name of SETTING_NAMES) assert.strictEqual(settingLabel(name), SETTING_LABELS[name]);
    for (const entry of allowList.entries) assert.include(entry.host, ".");
  });

  it("an allow-list entry can only name a setting the analyser knows", () => {
    assert.isTrue(isAllowList(allowList));
    const unknown: unknown = {
      ...allowList,
      entries: [
        {
          host: "telemetry.example.invalid",
          purpose: "Product analytics",
          trigger: "Always",
          setting: "enableTelemetry",
          source: "apps/server/src/telemetry.ts",
        },
      ],
    };
    assert.isFalse(isAllowList(unknown));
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
      const row = rows.find((candidate) => candidate.setting.includes(entry.setting));
      assert.isDefined(
        row,
        `PRIVACY.md has no row for ${entry.setting} under "Hosts you configure"`,
      );
      assert.strictEqual(row?.trigger, entry.trigger, entry.setting);
    }
  });

  it("a user-configured host is never allowed in the scripted session", () => {
    for (const entry of userConfiguredEntries(allowList)) {
      for (const setting of EVERY_STATE)
        assert.notInclude([...allowedHosts(allowList, setting)], entry.setting);
      assert.notProperty(entry, "host");
    }
  });

  it("every request a person starts has a PRIVACY.md row naming its host and trigger, and every row an entry", () => {
    const entries = userActionEntries(allowList);
    assert.isAbove(entries.length, 0);
    const rows = userActionRows();
    assert.strictEqual(rows.length, entries.length);
    for (const entry of entries) {
      const row = rows.find((candidate) => candidate.trigger === entry.trigger);
      assert.isDefined(
        row,
        `PRIVACY.md has no row under "Requests a person starts" for ${entry.purpose}`,
      );
      assert.include(row?.request ?? "", entry.host);
    }
  });

  it("a request a person starts is allowed in no session run", () => {
    for (const entry of userActionEntries(allowList)) {
      for (const setting of EVERY_STATE)
        assert.notInclude([...allowedHosts(allowList, setting)], entry.host);
      assert.notProperty(entry, "setting");
    }
  });

  it("allows each setting's entries in its own run, and only the ungated ones in any other", () => {
    for (const setting of SETTING_NAMES) {
      const own = allowList.entries.filter((entry) => entry.setting === setting).map((e) => e.host);
      assert.isAbove(own.length, 0, setting);
      assert.deepStrictEqual([...allowedHosts(allowList, setting)].toSorted(), own.toSorted());
      const others = EVERY_STATE.filter((s) => s !== setting);
      for (const other of others)
        for (const host of own)
          assert.isFalse(allowedHosts(allowList, other).has(host), `${host} in ${other}`);
    }
    const ungated = allowList.entries.filter((entry) => entry.setting === null).map((e) => e.host);
    for (const setting of EVERY_STATE)
      for (const host of ungated) assert.isTrue(allowedHosts(allowList, setting).has(host));
  });

  it("a session with every setting off allows loopback only", () => {
    assert.deepStrictEqual(settingsOn("off"), new Set());
    // Every entry is gated today, so with all off the hook's allow-list is empty and it refuses
    // every host but loopback; an ungated entry would be the one thing it still lets through.
    assert.deepStrictEqual(
      [...allowedHosts(allowList, "off")].toSorted(),
      allowList.entries.filter((entry) => entry.setting === null).map((entry) => entry.host),
    );
  });
});
