import { describe, expect, it } from "vite-plus/test";

import { buildPanelCsp, buildPanelCspHeader, panelResponseHeaders, srcdocDocument } from "./csp.ts";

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

describe("srcdocDocument", () => {
  it("puts the policy and referrer rule before the plugin's markup", () => {
    const html = "<!doctype html><html><head><script>alert(1)</script>";
    const document = srcdocDocument(html, { network: ["https://api.example.com"] });
    const policyAt = document.indexOf('http-equiv="Content-Security-Policy"');
    expect(policyAt).toBeGreaterThan(0);
    expect(policyAt).toBeLessThan(document.indexOf("<script>"));
    expect(document.indexOf('name="referrer" content="no-referrer"')).toBeLessThan(
      document.indexOf("<script>"),
    );
    expect(document.endsWith(html)).toBe(true);
    expect(document).toContain("connect-src https://api.example.com");
    expect(document).not.toContain("sandbox");
  });
});
