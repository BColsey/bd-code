---
id: deploy-guide
name: Deploy guide
description: Steps, prompts and files for shipping a build
author: BD Code
icon: package
slot: sidebar-tab
commands: true
---

# Deploy guide

Everything the on-call engineer needs. Read the [runbook](https://example.com/runbook) first, then check `deploy.status`.

| Step | Owner   | When    |
| ---- | ------- | ------- |
| Tag  | release | Monday  |
| Ship | on-call | Tuesday |

## Prompts

```prompt
Summarise open incidents from the last 24 hours.
```

```thread title="Plan the rollouts" provider="codex" mode="plan"
Draft a rollout plan for three regions with a pause after each.
```

```bash
bdcode deploy status --project deploy-guide
```

## Files

```file
docs/RELEASING.md
infra/deploy/regions.yaml

scripts/check-release.sh
```

## Checklist

- [ ] Tag pushed

- [ ] changelog updated
  - [ ] Internal changes listed
- [ ] Ship button pressed

1. First
2. Second

> Never skip the pause.

## Logo

![One red pixel](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==)

![The same pixel][pixel]

[pixel]: data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==

---

Done. See the ~~old~~ new process.
