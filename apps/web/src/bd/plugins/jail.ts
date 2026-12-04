// Every version 2 panel runs inside a "jail" document whose `frame-src` allows only the panel's own
// document. Chromium checks a frame's own navigations against its parent's `frame-src`, so a panel
// cannot navigate itself out with data (attack test 7). The jail relays messages, so the app knows
// the sender by the jail's window: only the jail's script posts as it, relaying only its panel.

export const JAIL_MARK = "bdPluginJail";

export type JailInner =
  | { readonly kind: "srcdoc"; readonly html: string }
  | { readonly kind: "src"; readonly url: string };

/** What the jail tells the app. `message` carries the panel's own message, unread by the jail. */
export type JailNotice =
  | { readonly kind: "message"; readonly data: unknown }
  | { readonly kind: "navigated" };

// A CSP source holds no spaces, quotes, commas or semicolons. IPv6 hosts cannot appear in one at
// all, so a panel served from one fails closed, as its own policy already does.
const FRAME_URL = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?\/[A-Za-z0-9._~%/-]*$/;

/** The source that lets the jail load the panel's document, and no other. `null` when unsafe. */
export function panelFrameSource(inner: JailInner): string | null {
  if (inner.kind === "srcdoc") return "'none'";
  let url: URL;
  try {
    url = new URL(inner.url);
  } catch {
    return null;
  }
  const source = `${url.origin}${url.pathname}`;
  return FRAME_URL.test(source) && !url.pathname.includes("/../") ? source : null;
}

// Escaping "<" keeps "</script>" and "<!--" in the panel's text from ending the jail's script.
const scriptLiteral = (value: string) => JSON.stringify(value).replaceAll("<", "\\u003c");

/**
 * The jail's `srcdoc`. Its own policy names `frame-src` only: a `srcdoc` panel inherits the jail's
 * policy, and anything more would narrow the panel's granted `connect-src` and images.
 */
export function jailDocument(inner: JailInner): string | null {
  const frameSource = panelFrameSource(inner);
  if (frameSource === null) return null;
  const load =
    inner.kind === "srcdoc"
      ? `frame.srcdoc = ${scriptLiteral(inner.html)};`
      : `frame.src = ${scriptLiteral(inner.url)};`;
  return `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="frame-src ${frameSource}">
<meta name="referrer" content="no-referrer">
<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}iframe{display:block;border:0;width:100%;height:100%}</style>
<body><script>
(function () {
  "use strict";
  var mark = ${scriptLiteral(JAIL_MARK)};
  function tell(kind, data) {
    var notice = {};
    notice[mark] = kind;
    if (kind === "message") notice.data = data;
    parent.postMessage(notice, "*");
  }
  var frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("allow", "clipboard-write");
  frame.setAttribute("title", "panel");
  var loads = 0;
  frame.addEventListener("load", function () {
    loads += 1;
    if (loads > 1) tell("navigated");
  });
  document.addEventListener("securitypolicyviolation", function (event) {
    if (event.effectiveDirective === "frame-src") tell("navigated");
  });
  window.addEventListener("message", function (event) {
    if (event.source === parent) {
      if (frame.contentWindow) frame.contentWindow.postMessage(event.data, "*");
    } else if (event.source === frame.contentWindow) {
      tell("message", event.data);
    }
  });
  ${load}
  document.body.appendChild(frame);
})();
</script></body>`;
}

/** Reads a jail's message. Call only for messages whose source is a jail the host made. */
export function readJailNotice(data: unknown): JailNotice | null {
  if (typeof data !== "object" || data === null) return null;
  const kind = (data as Record<string, unknown>)[JAIL_MARK];
  if (kind === "navigated") return { kind };
  if (kind === "message") return { kind, data: (data as Record<string, unknown>).data };
  return null;
}
