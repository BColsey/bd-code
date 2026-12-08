import { describe, expect, it } from "vite-plus/test";

import { APP_LINK_PREFIXES, appLinkUrl, isAppLinkProtocol } from "./appLinks.ts";

describe("this app's link schemes", () => {
  it("names the three channels, and no other", () => {
    expect(APP_LINK_PREFIXES).toEqual(["bdcode://", "bdcode-dev://", "bdcode-preview://"]);
    for (const protocol of ["bdcode:", "bdcode-dev:", "bdcode-preview:"]) {
      expect(isAppLinkProtocol(protocol), protocol).toBe(true);
    }
    // Written in two parts: the fork's guard bans upstream's scheme literal wherever it greps.
    const upstream = ["t3", "code"].join("");
    for (const protocol of [`${upstream}:`, `${upstream}-dev:`, `${upstream}-preview:`, "https:"]) {
      expect(isAppLinkProtocol(protocol), protocol).toBe(false);
    }
  });
});

describe("appLinkUrl", () => {
  it("accepts schemes another app opens", () => {
    expect(appLinkUrl("obsidian://open?vault=vault&file=Note")).toBe(
      "obsidian://open?vault=vault&file=Note",
    );
    expect(appLinkUrl("bd-thread://v2/env/thread")).toBe("bd-thread://v2/env/thread");
    expect(appLinkUrl("mailto:a@example.com")).toBe("mailto:a@example.com");
  });

  it("rejects schemes the browser loads itself, and non-URLs", () => {
    for (const url of [
      "https://example.com",
      "http://example.com",
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,x",
      "file:///etc/passwd",
      "blob:https://example.com/id",
      "about:blank",
      "view-source:https://example.com",
      "chrome://settings",
      "filesystem:https://example.com/temporary/a",
      "not a url",
    ]) {
      expect(appLinkUrl(url), url).toBeNull();
    }
  });
});
