---
name: gen-token
description: Generate a token to pair a browser, the mobile app, or a headless client with a BD Code server. Use for "gen token", "generate a token", "pairing token", "pair with BD Code", or "mint a token".
---

# Generate a BD Code pairing token

Pick the token by what has to pair. Run commands from the repository root with
`node apps/server/src/bin.ts <command>`, or `bdcode <command>` for an installed
release. Never commit, log, or screenshot a token, and hand the user a complete
pairing URL you have not opened yourself.

## Pair a browser or the mobile app: `pair`

```bash
node apps/server/src/bin.ts pair [--ttl 15m] [--label "ben-laptop"]
```

Finds the running server on this machine, prints a QR code, the pairing URL,
an app link, the token, and its expiry. One-time use, 5 minutes by default.
Give the user the whole pairing URL; they open it once per browser profile or
device. If the token was consumed or expired, run it again.

It needs a running server. Start one with `vp run dev` (dev state under the
worktree's `.bdcode`) or `bdcode serve`, and read ports from its output. Never
point it at `~/.bdcode/userdata`. Inside a linked worktree it only looks at that
worktree's server; pass `--base-dir <dir>` for one elsewhere. Add `--tailscale`
to publish over the tailnet, or `--public-url <origin>` behind a proxy you have
confirmed reaches this server. A protocol-mismatch error names the release to
install by hand; do not pair across versions.

## Pair against a known state directory: `auth pairing create`

Use when the server's `--base-dir` is known and discovery is unwanted, as the
[mobile helper](../test-bd-mobile/scripts/pair-client.sh) does:

```bash
node apps/server/src/bin.ts auth pairing create \
  --base-dir .bdcode --base-url http://127.0.0.1:<port> --ttl 15m --label agent
```

Prints `Pair URL: ...` when `--base-url` is given, or JSON with `--json`.
`auth pairing list` and `auth pairing revoke <id>` manage issued tokens.

## Headless or remote API client: `auth session issue`

A scoped bearer token instead of a one-time pairing link:

```bash
node apps/server/src/bin.ts auth session issue --ttl 30d --label ci --token-only
```

Prints only the token with `--token-only`; `auth session list` and
`auth session revoke <id>` manage sessions without revealing tokens.

## Reusable dev credential across worktrees

For many dev servers on one trusted hostname, set one fixed value once in the
main checkout's gitignored `.env` (linked into worktrees), then restart
`vp run dev --share`:

```bash
echo "BDCODE_DEV_AUTH_TOKEN=$(openssl rand -hex 32)" >> .env
```

At least 32 characters. It grants admin access, only web dev servers honor it,
and normal credentials always win. Use the pairing URL the dev server prints.
