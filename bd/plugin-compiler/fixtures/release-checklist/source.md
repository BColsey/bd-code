---
id: release-checklist
name: Release checklist
version: 0.1.0
description: Steps and prompts for cutting a release
slot: right-panel
icon: rocket
---

# Release checklist

Work through these in order.

## Before you start

- [ ] Main is green
- [ ] Changelog is up to date

## Draft the notes

```prompt title="Draft release notes"
Read the commits since the last tag and draft release notes
grouped by feature, fix and internal change.
```

## Run the checks

```thread title="Run release checks" mode="plan"
Run the full check suite and summarise any failures.
Do not fix anything yet.
```

## Reference

```file
docs/RELEASING.md
```
