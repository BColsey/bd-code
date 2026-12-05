# Privacy closeout: the last rebrand leftovers before release 1

Implementation guide: 4.2 (self-update), 4.3 (provider update checks), 4.5 (T3 services), 4.7
(done when), 11.4, 13 items 6 and 7. ADR-0004 and its successor ADR-0009. Spec for the worker
that closes milestone 1 on `bd/release-1`.

## Status

- [x] 1. Self-update: every download path found, stubbed, tested and guarded (ADR-0009), commit
      `7afae82d93`. Table in ADR-0009 and in the task report.
- [x] 2. `triage` names BD Code's own repository (identity `repository`, through the rename tool's
      sweep); PRIVACY.md's "Requests a person starts" and `allow-list.json`'s `userActions` agree.
- [ ] 3. Install hints point at T3: fix through the rename tool.
- [ ] 4. SSH runner installs under `~/.t3`: fix through the rename tool, with tests.
- [ ] 5. `X-Forwarded-Host` honoured regardless of proxy trust: fix, with attack tests.
- [ ] 6. Plugin sample browser test times out under load: find the cause.
- [ ] 7. Done-when evidence: egress session, PRIVACY.md, guard coverage, boxes ticked.
- [ ] 8. Provider update checks: confirm the code and PRIVACY.md agree.

Next: item 3, the install hints.
