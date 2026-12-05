# Privacy closeout: the last rebrand leftovers before release 1

Implementation guide: 4.2 (self-update), 4.3 (provider update checks), 4.5 (T3 services), 4.7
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
      every `$HOME/.t3` in the remote scripts); a T3 Code install under `~/.t3` on the host is
      neither adopted, stopped nor touched (test in `packages/ssh/src/tunnel.test.ts`).
- [x] 5. `X-Forwarded-Host` is a configured proxy's word only (`EnvironmentAuth.ts`, through
      `peerView`): a stranger's header no longer vouches for its origin on a cookie-authenticated
      HTTP request or socket upgrade. Attack tests in `EnvironmentAuth.test.ts` fail on the old
      code (a full-scope session was returned) and pass now; guard rules added.
- [ ] 6. Plugin sample browser test times out under load: find the cause.
- [ ] 7. Done-when evidence: egress session, PRIVACY.md, guard coverage, boxes ticked.
- [ ] 8. Provider update checks: confirm the code and PRIVACY.md agree.

Next: item 6, the plugin sample browser test timeout.
