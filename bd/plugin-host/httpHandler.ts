// Routes for plugin host version 2 (bd/specs/plugin-host-v2.md). `/api/bd-plugins` is an alias of
// `/api/m3-plugins`; both reach this handler after the session check.
import {
  handleM3PluginHttpRequest,
  type M3PluginHttpRequest,
  type M3PluginHttpResponse,
} from "../../m3/plugin-host/server/httpHandler.ts";
import { panelResponseHeaders } from "../plugin-policy/csp.ts";
import { HostError, type BdPluginHost, type PrepareInput } from "./BdPluginHost.ts";

export interface BdPluginRequestContext {
  /** The session may run programs (`terminal:operate`), not only maintain the environment. */
  readonly canRunPrograms: boolean;
}

const json = (body: unknown, status = 200): M3PluginHttpResponse => ({
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  body: JSON.stringify(body),
});

const fail = (message: string, status = 400) => json({ ok: false, error: message }, status);

async function readBody(request: M3PluginHttpRequest): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await request.readText());
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** `<first>/<rest>` after a prefix, with the first segment decoded. */
function split(pathname: string, prefix: string): { readonly id: string; readonly rest: string } {
  const remainder = pathname.slice(prefix.length);
  const slash = remainder.indexOf("/");
  const head = slash === -1 ? remainder : remainder.slice(0, slash);
  let id = "";
  try {
    id = decodeURIComponent(head);
  } catch {
    // An undecodable id matches no plugin.
  }
  return { id, rest: slash === -1 ? "" : remainder.slice(slash + 1) };
}

function prepareInput(body: Record<string, unknown>): PrepareInput | undefined {
  if (text(body.review)) return { review: text(body.review) };
  if (text(body.update)) return { update: text(body.update) };
  if (!text(body.source)) return undefined;
  return {
    source: text(body.source),
    ...(text(body.id) ? { id: text(body.id) } : {}),
    ...(body.link === true ? { link: true } : {}),
  };
}

async function route(
  host: BdPluginHost,
  request: M3PluginHttpRequest,
  context: BdPluginRequestContext,
): Promise<M3PluginHttpResponse> {
  const url = new URL(request.url, "http://localhost");
  const base = "/api/m3-plugins";
  const pathname = url.pathname.startsWith("/api/bd-plugins")
    ? `${base}${url.pathname.slice("/api/bd-plugins".length)}`
    : url.pathname;
  const method = request.method;
  const at = (path: string, verb: string) => pathname === `${base}${path}` && method === verb;

  if (at("", "GET")) return json(await host.list());
  if (at("/install", "POST")) {
    return fail("This install skips consent. Use install/prepare and install/confirm.", 410);
  }
  if (at("/settings", "GET")) return json({ ok: true, ...(await host.settings()) });
  if (at("/settings", "POST")) {
    const body = await readBody(request);
    if (typeof body.helperProcesses !== "boolean") {
      return fail('Field "helperProcesses" must be true or false.');
    }
    const settings = await host.setSettings(
      { helperProcesses: body.helperProcesses },
      context.canRunPrograms,
    );
    return json({ ok: true, ...settings });
  }
  if (at("/install/prepare", "POST")) {
    const input = prepareInput(await readBody(request));
    if (!input) return fail('Send "source", "update" or "review".');
    return json({ ok: true, ...(await host.prepare(input, context.canRunPrograms)) });
  }
  if (at("/install/confirm", "POST")) {
    const body = await readBody(request);
    const plugin = await host.confirm(
      { stagingId: text(body.stagingId), termsDigest: text(body.termsDigest) },
      context.canRunPrograms,
    );
    return json({ ok: true, plugin });
  }
  if (at("/install/cancel", "POST")) {
    await host.cancel(text((await readBody(request)).stagingId));
    return json({ ok: true });
  }
  if (at("/uninstall", "POST")) {
    const pluginId = text((await readBody(request)).pluginId);
    if (!pluginId) return fail('Missing required field "pluginId".');
    return json({ ok: true, removed: await host.uninstall(pluginId), pluginId });
  }
  if (at("/toggle", "POST")) {
    const body = await readBody(request);
    const pluginId = text(body.pluginId);
    if (!pluginId || typeof body.enabled !== "boolean") {
      return fail('Fields "pluginId" and boolean "enabled" are required.');
    }
    return json({
      ok: true,
      plugin: await host.setEnabled(pluginId, body.enabled, context.canRunPrograms),
    });
  }
  if (at("/reload", "POST")) return json({ ok: true, ...(await host.reload()) });
  if (at("/frame", "POST")) {
    const pluginId = text((await readBody(request)).pluginId);
    return json({ ok: true, ...(await host.mintFrame(pluginId)) });
  }
  if (at("/frame/renew", "POST")) {
    return json({
      ok: true,
      expiresAt: await host.renewFrame(text((await readBody(request)).token)),
    });
  }
  if (at("/frame/revoke", "POST")) {
    host.tokens.revoke(text((await readBody(request)).token));
    return json({ ok: true });
  }

  if (pathname.startsWith(`${base}/srcdoc/`) && method === "GET") {
    return json({ ok: true, srcdoc: await host.srcdoc(split(pathname, `${base}/srcdoc/`).id) });
  }
  if (pathname.startsWith(`${base}/storage/`)) {
    const { id } = split(pathname, `${base}/storage/`);
    if (method === "GET") {
      return json({
        ok: true,
        value: await host.storageGet(id, url.searchParams.get("key") ?? ""),
      });
    }
    if (method === "POST") {
      const body = await readBody(request);
      await host.storageSet(id, typeof body.key === "string" ? body.key : "", body.value ?? null);
      return json({ ok: true });
    }
  }

  // Version 1 routes: same-origin files and the sidecar proxy, for full-trust plugins only.
  if (pathname.startsWith(`${base}/static/`) && method === "GET") {
    const { id, rest } = split(pathname, `${base}/static/`);
    const file = await host.fullTrustFile(id, rest);
    if (!file) return fail("Plugin asset not found.", 404);
    return {
      status: 200,
      headers: {
        "content-type": file.contentType,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
      body: file.bytes,
    };
  }
  if (pathname.startsWith(`${base}/sidecar/`)) {
    const { id } = split(pathname, `${base}/sidecar/`);
    if (!(await host.fullTrustSidecar(id))) return fail("Plugin not found.", 404);
    return handleM3PluginHttpRequest(host.manager, { ...request, url: `${pathname}${url.search}` });
  }
  if (at("/sdk.js", "GET") || at("/event", "POST")) {
    return handleM3PluginHttpRequest(host.manager, { ...request, url: `${pathname}${url.search}` });
  }
  return fail("Unknown plugin endpoint.", 404);
}

/** The authenticated plugin routes. Errors come back as `{ ok: false, error }`. */
export async function handleBdPluginHttpRequest(
  host: BdPluginHost,
  request: M3PluginHttpRequest,
  context: BdPluginRequestContext,
): Promise<M3PluginHttpResponse> {
  try {
    return await route(host, request, context);
  } catch (error) {
    if (error instanceof HostError) return fail(error.message, error.status);
    return fail(error instanceof Error ? error.message : String(error), 500);
  }
}

const firstValue = (value: string | ReadonlyArray<string> | undefined) =>
  (typeof value === "string" ? value : value?.[0])?.split(",")[0]?.trim();

/**
 * The origin the browser used, for the frame's CSP folder source. Anything odd gives undefined,
 * and the CSP builder drops a folder it cannot write safely, so the panel's files are blocked.
 */
export function requestOrigin(request: M3PluginHttpRequest): string | undefined {
  const host = (
    firstValue(request.headers["x-forwarded-host"]) ?? firstValue(request.headers.host)
  )?.toLowerCase();
  const proto = firstValue(request.headers["x-forwarded-proto"])?.toLowerCase() ?? "http";
  if (!host || (proto !== "http" && proto !== "https")) return undefined;
  return `${proto}://${host}`;
}

/**
 * `GET|POST /api/bd-plugin-frames/<id>/<token>/<path>`. No session: the token is the credential,
 * and it opens only that plugin's files or its helper.
 */
export async function handleBdPluginFrameRequest(
  host: BdPluginHost,
  request: M3PluginHttpRequest,
): Promise<M3PluginHttpResponse> {
  const prefix = "/api/bd-plugin-frames/";
  const pathname = new URL(request.url, "http://localhost").pathname;
  const notFound: M3PluginHttpResponse = {
    status: 404,
    headers: panelResponseHeaders(),
    body: "Not found.",
  };
  if (!pathname.startsWith(prefix)) return notFound;
  const { id, rest } = split(pathname, prefix);
  const slash = rest.indexOf("/");
  if (slash === -1) return notFound;
  try {
    return await host.serveFrame(
      id,
      rest.slice(0, slash),
      rest.slice(slash + 1),
      request,
      requestOrigin(request),
    );
  } catch {
    return notFound;
  }
}
