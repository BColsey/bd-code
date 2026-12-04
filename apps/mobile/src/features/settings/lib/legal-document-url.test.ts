import { describe, expect, it } from "vite-plus/test";

import { BD_IDENTITY } from "../../../../../../bd/rebrand/identity.ts";
import { isLegalDocumentUrl, LEGAL_URL } from "./legal-document-url";

const REPOSITORY_URL = `https://github.com/${BD_IDENTITY.releasesRepository}`;

describe("legal documents", () => {
  it("live in the repository, not on T3 Code's site", () => {
    expect(LEGAL_URL).toBe(REPOSITORY_URL);
    expect(LEGAL_URL).not.toContain("t3.codes");
  });

  it("open the repository's documents in the app", () => {
    expect(isLegalDocumentUrl(LEGAL_URL)).toBe(true);
    expect(isLegalDocumentUrl(`${REPOSITORY_URL}/blob/main/PRIVACY.md#hosts-you-configure`)).toBe(
      true,
    );
    expect(isLegalDocumentUrl(`${REPOSITORY_URL}/blob/main/SECURITY.md`)).toBe(true);
    expect(isLegalDocumentUrl(`${REPOSITORY_URL}/blob/main/LICENSE`)).toBe(true);
  });

  it.each([
    "https://t3.codes/legal",
    `${REPOSITORY_URL}/blob/upstream-main/PRIVACY.md`,
    `${REPOSITORY_URL}/issues`,
    "https://example.com/legal",
    "javascript:alert(1)",
  ])("rejects a URL outside the legal-document allowlist: %s", (url) => {
    expect(isLegalDocumentUrl(url)).toBe(false);
  });
});
