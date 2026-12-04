// BD Code's legal documents are the repository's own: the rebrand tool writes the repository in.
const REPOSITORY_URL = "https://github.com/BColsey/bd-code";
const DOCUMENTS_URL = `${REPOSITORY_URL}/blob/main`;

/** The repository, where the privacy policy, the security policy and the licence are listed. */
export const LEGAL_URL = REPOSITORY_URL;
const PRIVACY_POLICY_URL = `${DOCUMENTS_URL}/PRIVACY.md`;
const SECURITY_POLICY_URL = `${DOCUMENTS_URL}/SECURITY.md`;
const LICENSE_URL = `${DOCUMENTS_URL}/LICENSE`;

const ALLOWED_LEGAL_DOCUMENT_URLS = [
  LEGAL_URL,
  PRIVACY_POLICY_URL,
  SECURITY_POLICY_URL,
  LICENSE_URL,
] as const;

function webDocumentIdentity(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;

    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    return `${url.origin}${pathname}`;
  } catch {
    return null;
  }
}

const ALLOWED_LEGAL_DOCUMENT_IDENTITIES = new Set(
  ALLOWED_LEGAL_DOCUMENT_URLS.map(webDocumentIdentity).filter(
    (value): value is string => value !== null,
  ),
);

export function isLegalDocumentUrl(value: string): boolean {
  const identity = webDocumentIdentity(value);
  return identity !== null && ALLOWED_LEGAL_DOCUMENT_IDENTITIES.has(identity);
}
