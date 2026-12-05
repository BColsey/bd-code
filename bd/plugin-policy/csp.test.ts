import { describe, expect, it } from "vite-plus/test";

import {
  buildConnectionAllowlist,
  buildPanelCsp,
  buildPanelCspHeader,
  panelResponseHeaders,
  withoutWebRtc,
} from "./csp.ts";

const directives = (policy: string) =>
  new Map(
    policy.split("; ").map((directive) => {
      const [name = "", ...values] = directive.split(" ");
      return [name, values] as const;
    }),
  );

const FOLDER = "https://host.example:3773/api/bd-plugin-frames/notes/tok_EN-1/";

describe("buildPanelCsp", () => {
  it("allows no network by default, inline script and style, and data/blob images", () => {
    expect(buildPanelCsp()).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
        "img-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'",
    );
  });

  it("adds granted origins to connect-src only", () => {
    const policy = directives(
      buildPanelCsp({ network: ["https://api.example.com", "wss://live.example.com"] }),
    );
    expect(policy.get("connect-src")).toEqual([
      "https://api.example.com",
      "wss://live.example.com",
    ]);
    for (const name of ["script-src", "style-src", "img-src"]) {
      expect(policy.get(name)?.join(" ")).not.toContain("example.com");
    }
  });

  it("drops anything that could rewrite the policy", () => {
    const policy = buildPanelCsp({
      network: ["https://a.example; script-src *", "*", "'unsafe-eval'"],
      folder: "https://host.example/x; connect-src */",
    });
    expect(policy).toBe(buildPanelCsp());
  });

  it("lets a multi-file panel load its own folder, never the whole origin", () => {
    const policy = directives(buildPanelCsp({ folder: FOLDER }));
    for (const name of ["script-src", "style-src", "img-src", "font-src", "media-src"]) {
      expect(policy.get(name)).toContain(FOLDER);
    }
    expect(policy.get("connect-src")).toEqual(["'none'"]);
    expect(buildPanelCsp({ folder: FOLDER })).not.toContain("'self'");
  });

  it("lets a helper process page reach its helper through its own folder", () => {
    expect(directives(buildPanelCsp({ folder: FOLDER, helper: true })).get("connect-src")).toEqual([
      FOLDER,
    ]);
  });
});

describe("panel response headers", () => {
  it("sandboxes the document and sends no referrer", () => {
    expect(buildPanelCspHeader()).toMatch(/; sandbox allow-scripts$/);
    const headers = panelResponseHeaders({ folder: FOLDER });
    expect(headers["referrer-policy"]).toBe("no-referrer");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(Object.keys(headers)).not.toContain("set-cookie");
  });
});

describe("buildConnectionAllowlist", () => {
  it("allows no connection and no WebRTC by default", () => {
    expect(buildConnectionAllowlist()).toBe("(); webrtc=block");
  });

  it("allows the panel's own folder and its granted origins, and still no WebRTC", () => {
    expect(
      buildConnectionAllowlist({
        folder: FOLDER,
        network: ["https://api.example.com:8443", "wss://live.example.com"],
      }),
    ).toBe(
      `("${FOLDER}*" "https://api.example.com:8443/*" "wss://live.example.com/*"); webrtc=block`,
    );
  });

  it("drops anything that could rewrite the header or widen a pattern", () => {
    expect(
      buildConnectionAllowlist({
        network: ['https://a.example"); webrtc=allow', "https://*.example", "*"],
        folder: 'https://host.example/x"; webrtc=allow/',
      }),
    ).toBe(buildConnectionAllowlist());
  });

  it("goes out with every panel response", () => {
    expect(panelResponseHeaders({ folder: FOLDER })["connection-allowlist"]).toBe(
      `("${FOLDER}*"); webrtc=block`,
    );
  });
});

describe("withoutWebRtc", () => {
  const NO_WEBRTC =
    "<script>delete window.RTCPeerConnection;delete window.webkitRTCPeerConnection</script>";
  const run = (html: string | Uint8Array) =>
    new TextDecoder().decode(
      withoutWebRtc(typeof html === "string" ? new TextEncoder().encode(html) : html),
    );

  it("puts its script right after a leading doctype, so the page keeps standards mode", () => {
    expect(run("\n <!DOCTYPE html><script>x()</script>")).toBe(
      `\n <!DOCTYPE html>${NO_WEBRTC}<script>x()</script>`,
    );
  });

  it("goes first when anything but whitespace comes before the doctype", () => {
    for (const html of [
      "<p>no doctype</p>",
      "<!--><script>x()</script>--><!doctype html>",
      "\0<!doctype html>",
      "",
    ]) {
      expect(run(html)).toBe(NO_WEBRTC + html);
    }
  });

  it("drops a UTF-8 byte-order mark and leaves no other way to change the encoding", () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("<!doctype html>")]);
    expect(run(bom)).toBe(`<!doctype html>${NO_WEBRTC}`);
    const utf16 = new Uint8Array([0xff, 0xfe, 0x3c, 0x00, 0x70, 0x00]);
    expect(run(utf16).startsWith(NO_WEBRTC)).toBe(true);
  });
});
