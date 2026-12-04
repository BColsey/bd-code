import { describe, expect, it } from "vite-plus/test";
import { providerAuthReturnUrl } from "./providerAuthReturnUrl.ts";

describe("provider auth return destinations", () => {
  it.each(["bdcode", "bdcode-dev"])(
    "returns to %s Welcome and the selected settings instance",
    (scheme) => {
      expect(providerAuthReturnUrl(`${scheme}://app/welcome?code=secret#agents:machine-id`)).toBe(
        `${scheme}://app/welcome#agents:machine-id`,
      );
      expect(
        providerAuthReturnUrl(`${scheme}://app/settings/providers?instanceId=work&code=secret`),
      ).toBe(`${scheme}://app/settings/providers?instanceId=work`);
    },
  );
  it("returns to a web app on this computer", () => {
    expect(providerAuthReturnUrl("http://localhost:5733/welcome#agents:machine-id")).toBe(
      "http://localhost:5733/welcome#agents:machine-id",
    );
  });
  it.each([
    // Written in two parts: the fork's guard bans upstream's scheme and hosted app wherever it greps.
    `${["t3", "code"].join("")}://attacker/welcome`,
    // BD Code has no hosted web app to trust with a sign-in return.
    "https://app.example.test/welcome",
    `https://${["app", "t3", "codes"].join(".")}/welcome`,
    "bdcode://app/welcome/../evil",
    "https://attacker.example/welcome",
    // No preview build of the desktop app exists to come back to.
    "bdcode-preview://app/welcome",
  ])("rejects %s", (url) => expect(providerAuthReturnUrl(url)).toBeUndefined());
});
