import { describe, expect, it } from "vite-plus/test";

import { promptLinkFor } from "./copyPromptLink.ts";

describe("promptLinkFor", () => {
  // The same gate as the pairing link: a page another device can open, not the desktop
  // renderer's bdcode://app and not loopback. Where it fails the action stays hidden.
  it.each([
    ["bdcode://app/", null],
    ["http://127.0.0.1:3774/", null],
    ["http://localhost:5173/", null],
    ["not a URL", null],
    [
      "https://host.example.ts.net/settings",
      "https://host.example.ts.net/new?prompt=Rate+my+swearing",
    ],
    ["http://192.168.1.20:3773/", "http://192.168.1.20:3773/new?prompt=Rate+my+swearing"],
  ])("from %s", (href, expected) => {
    expect(promptLinkFor("Rate my swearing", undefined, href)).toBe(expected);
  });

  it("adds the repository, provider and model the context names", () => {
    expect(
      promptLinkFor(
        "Fix the build",
        { repository: { owner: "octo", name: "widgets" }, provider: "codex", model: "gpt-5.5" },
        "https://host.example.ts.net/",
      ),
    ).toBe(
      "https://host.example.ts.net/new?prompt=Fix+the+build&repo=octo%2Fwidgets&provider=codex&model=gpt-5.5",
    );
  });

  it("stays hidden for an empty or oversized prompt on a shareable page", () => {
    expect(promptLinkFor("   ", undefined, "https://host.example.ts.net/")).toBeNull();
    expect(promptLinkFor("x".repeat(8_001), undefined, "https://host.example.ts.net/")).toBeNull();
  });
});
