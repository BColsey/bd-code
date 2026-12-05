# Privacy closeout: the last rebrand leftovers before release 1

Implementation guide: 4.2 (self-update), 4.3 (provider update checks), 4.5 (T3 services), 4.7
(done when), 11.4, 13 items 6 and 7. ADR-0004 and its successor ADR-0009. Spec for the worker
that closes milestone 1 on `bd/release-1`.

## Status

- [ ] 1. Self-update: every download path found, stubbed, tested and guarded (ADR-0009). Table below.
- [ ] 2. `triage` reaches T3's repository: verify, fix, PRIVACY.md, allow-list.
- [ ] 3. Install hints point at T3: fix through the rename tool.
- [ ] 4. SSH runner installs under `~/.t3`: fix through the rename tool, with tests.
- [ ] 5. `X-Forwarded-Host` honoured regardless of proxy trust: fix, with attack tests.
- [ ] 6. Plugin sample browser test times out under load: find the cause.
- [ ] 7. Done-when evidence: egress session, PRIVACY.md, guard coverage, boxes ticked.
- [ ] 8. Provider update checks: confirm the code and PRIVACY.md agree.

Next: item 1.
