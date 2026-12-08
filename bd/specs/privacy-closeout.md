# Privacy closeout: the last rebrand leftovers before release 1

Implementation guide: 4.2 (self-update), 4.3 (provider update checks), 4.5 (upstream services), 4.7
(done when), 11.4, 13 items 6 and 7. ADR-0004 and its successor ADR-0009. Spec for the worker
that closes milestone 1 on `bd/release-1`.

## Status

- [x] 1. Self-update: every download path found, stubbed, tested and guarded (ADR-0009), commit
      `7afae82d93`. Table in ADR-0009 and in the task report.
- [x] 2. `triage` names BD Code's own repository (identity `repository`, through the rename tool's
      sweep); PRIVACY.md's "Requests a person starts" and `allow-list.json`'s `userActions` agree.
- [x] 3. Install hints and links: every `t3.codes` / `pingdotgg` string a user can follow is
      BD Code's own (identity, through the rename tool); with no hosted installer and no npm
      package, hints name the release archive and its install scripts. Guard rule added.
- [x] 4. SSH runner installs under `~/.bdcode` (commit `7afae82d93`, rename-tool anchors on
      every `$HOME/.t3` in the remote scripts); an upstream install under `~/.t3` on the host is
      neither adopted, stopped nor touched (test in `packages/ssh/src/tunnel.test.ts`).
- [x] 5. `X-Forwarded-Host` is a configured proxy's word only (`EnvironmentAuth.ts`, through
      `peerView`): a stranger's header no longer vouches for its origin on a cookie-authenticated
      HTTP request or socket upgrade. Attack tests in `EnvironmentAuth.test.ts` fail on the old
      code (a full-scope session was returned) and pass now; guard rules added.
- [x] 6. Plugin sample browser test: the fixture is cheap (two loopback servers, a UDP socket,
      a temp home); the cost was one `it` with about eighteen sequential browser-driver round trips
      through nested sandboxed frames. Split into three tests with every assertion kept, each
      under a second alone and under a 24-process CPU load. No per-test timeout (the project's
      rule is that the project timeout is the ceiling).
- [x] 7. Done-when evidence: `node bd/egress-test/session.ts` on the final tree passes in all
      three states (0 attempts off loopback); `allow-list.test.ts` passes (PRIVACY.md and the
      allow-list agree both ways); the guard covers every section 4 rule (4.3's two-host rule
      added); the four boxes in guide 4.7 are ticked with evidence. `vp run check:changed
      bd/release-1 --timeout 5400` passed: format, lint, knip, typecheck (49 packages), 41 test
      files (496 tests), react compiler.
- [x] 8. Provider update checks: the code keeps M3 Code's quieter behaviour. No start-up or timer
      fetch; `registry.npmjs.org` and `releases.openai.com` are asked only when an enabled,
      installed provider shows its snapshot or a client watches an installation, behind
      `enableProviderUpdateChecks` (`maintenanceResolver.ts`, `ClaudeDriver.ts`, `CodexDriver.ts`).
      Guide 4.3 and 13 item 6 say so; PRIVACY.md says so beside the two rows.

Next: owner review (update stubs, the trusted-proxy change, the allow-list), then merge.
