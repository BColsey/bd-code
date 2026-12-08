# Upstream names: what goes, what stays

**Status:** decided by the owner on 2026-12-07. Option C of the three put to them.

BD Code started as a fork of M3 Code, itself a fork of T3 Code. The owner does not want an
upstream name anywhere a person, an agent or an integration can see. The one exception is the
acknowledgement of where the code started. Names that exist only inside the source stay, so that
merging upstream stays possible.

This supersedes two earlier rules: guide section 3.3 ("leave internal names alone" also covered
the names this spec renames) and the anchoring of ADR-0001, which covered visible text only.
ADR-0010 records the decision.

## 1. What counts as visible

| Kind                                                         | Examples                                                    | Verdict |
| ------------------------------------------------------------ | ----------------------------------------------------------- | ------- |
| A person reads it in the app, the CLI, a log or the docs     | "T3 Code", `bdcode --help`, the settings pages              | goes    |
| An agent reads it: instructions, skills, tool names and text | `AGENTS.md`, the skills, MCP tool names and descriptions    | goes    |
| An integration codes against it                              | environment variables, headers, URL paths, file names       | goes    |
| Shipped with a release and named after upstream              | `t3-resource-monitor`, `t3code.admx`, asset file names      | goes    |
| Inside the source only                                       | `@t3tools/*`, `T3*` types, CSS classes, storage keys, files | stays   |

## 2. What the shipped build showed

A scan of release `1.0.0-release-1` found, in the web client and the server executable:

- 123 environment-variable names (`T3CODE_*`, `T3_*`); 38 MCP tool names (`t3_*`);
- the headers `x-t3-context-fragment`, `x-t3-hook-outcome`, `x-t3-orchestration-protocol`,
  `x-t3-relay-delivery`, `x-t3-relay-delivery-id`, `x-t3-relay-received-at`, `x-t3-tunnel-disabled`,
  `x-t3-tunnel-port-refused`, `x-t3code-credential-source`;
- `/.well-known/t3/environment` and `/.well-known/t3/desktop-readiness`;
- the project settings file `t3.json`, with the schema address `https://t3.codes/schema/t3.json`;
- the thread link scheme `t3-thread://v1/`;
- the binary `t3-resource-monitor`, the templates `t3code.admx`, `t3code.adml`,
  `t3code.mobileconfig`, `t3code-url-handler.desktop`, and an icon asset named `t3-black-…`;
- two strings "T3 Code"; `M3Plugin` and `m3-plugins` in the plugin host.

The target is a scan of a new release that finds none of these.

## 3. Rules

### 3.1 Done (commit `f8f64479c8`)

- Every `T3CODE_<X>` is `BDCODE_<X>` and every `T3_<X>` is `BD_<X>`, in every tracked text file.
  `BDCODE_HOME` and `BDCODE_ANDROID_GOOGLE_SERVICES_FILE` were the fork's own earlier renames of
  the same variables; the code that read `T3CODE_HOME` as a fallback now reads one variable twice.
- `x-t3-<name>` is `x-bd-<name>`; `x-t3code-credential-source` is `x-bdcode-credential-source`.
- `/.well-known/t3/…` is `/.well-known/bdcode/…`.
- The 38 tools defined with `Tool.make("t3_…")` are `bd_…`, with every exact reference.

### 3.2 The names the rest of the work uses

| Was                                                                   | Is                                              |
| --------------------------------------------------------------------- | ----------------------------------------------- |
| `t3.json`                                                             | `bdcode.json`                                   |
| `t3-thread://v1/<threadId>`                                           | `bd-thread://v1/<threadId>`                     |
| `t3-<version>-<platform>-<arch>`                                      | `bdcode-<version>-<platform>-<arch>`            |
| `t3-resource-monitor`                                                 | `bd-resource-monitor`                           |
| `t3code.admx`, `.adml`, `.mobileconfig`, `t3code-url-handler.desktop` | `bdcode.admx`, …                                |
| skills `test-t3-app`, `test-t3-mobile`, `t3-workflows`                | `test-bd-app`, `test-bd-mobile`, `bd-workflows` |

### 3.3 Still to do, with judgement

1. **Tool names not written as one literal.** `packages/shared/src/t3McpToolPresentation.ts`
   maps tool names to the labels a person reads, and still has `t3_*` keys and the label
   "an M3 thread". `apps/server/src/mcp/toolkits/toolSearch/tools.ts` says `t3_thread_*`.
   `bd/hermes/skills/bd-coordinator/SKILL.md` says `t3_thread_*`, and its snapshot
   `bd/hermes/skillSnapshot.json` is generated from it. Find every tool name the server can
   expose, however it is built, and rename it in one pass.
2. **Project settings file.** `t3.json` becomes `bdcode.json`. The schema address points at the
   schema as checked in to this repository, or is removed if none is checked in; it never points at
   another host. When `bdcode.json` is absent and `t3.json` is present, read `t3.json`, say so in
   one log line, and never write it. Rename this repository's own file.
3. **Thread links.** Emit `bd-thread://v1/`; accept `t3-thread://v1/` when opening a link, so the
   transcripts already stored keep working.
4. **Artifacts and templates.** The archive stem, the monitor binary, the policy templates and
   the desktop file, in the code that names them, their tests, and the install scripts.
5. **Strings and file names in the build.** The two "T3 Code" strings in the server, what remains
   of `t3.codes`, each use of `com.t3tools.t3code` (keep it only where it is a legacy name BD Code
   refuses to adopt), and shipped files named after upstream.
6. **The plugin host.** What a plugin author sees is BD Code's: `window.BDPlugin`, the `bd:`
   prefix, `/api/bd-plugins`. The version 1 aliases keep working and stay out of the docs.
7. **Prose.** Everything a person or an agent reads says BD Code, corrected where a word-for-word
   swap would make the sentence untrue.
8. **The rebrand tool** re-applies 3.1 and 3.2 after an upstream merge. Run twice, it changes
   nothing. It fails and names the file when an anchor moves.
9. **The guard.** `scripts/check-fork-invariants.sh` fails on any name from sections 3.1 and 3.2
   outside section 4. A new script scans a built release the way section 2 was measured and fails
   on any hit; CI runs it after `build-exe`.

## 4. What stays

**Acknowledgement.** `LICENSE` (the copyright lines), `TRADEMARK.md`, the one statement in
`README.md`, `bd/adr/`, `bd/specs/implementation-guide.md`,
`bd/specs/decisions/inherited-test-failures.md`, and `bd/origin/` (the upstream changelog, moved
there from the root, with a page saying what BD Code started from).

**The rebrand tool.** `bd/rebrand/` has to contain the upstream words to replace them.

**Migration and compatibility, until the owner's cutover is done.** The importer and the cutover
tooling name T3 Code because adopting a T3 Code install is what they do: `bd/cutover/`,
`bd/specs/release-1-cutover.md`, `bd/specs/rehearsal-isolation.md`,
`docs/operations/04_cutover-from-t3-code.md`, `apps/server/src/cli/import*.ts`. With them: the
`t3.json` and `t3-thread://` read fallbacks, the legacy profile names, and recorded test fixtures
that quote what a provider received. ADR-0010 lists these as the follow-up.

**Inside the source.** `@t3tools/*`, `T3*` identifiers, CSS classes and `data-` attributes,
storage keys, the `application/x-t3code-*` clipboard types, internal file and folder names, code
comments, `patches/`, `.repos/`, the third-party licence catalogue.

## 5. Who edits what

Two workers, two worktrees, no shared file.

- **Names and contracts:** `apps/`, `packages/`, `infra/`, `native/`, `scripts/`, `evals/`,
  `.github/` (not Markdown), `.devcontainer/`, `packaging/`, `oxlint-plugin-t3code/`, `m3/`,
  `assets/`, the root configuration, and `bd/` other than `bd/specs/`, `bd/adr/` and Markdown.
- **Prose:** `AGENTS.md`, the root Markdown, `docs/`, `.agents/`, `skills/`, `.github/` Markdown,
  `bd/specs/`, `bd/adr/`, and Markdown inside the first worker's folders.

`AGENTS.md`, `SECURITY.md` and `CONTRIBUTING.md` are rewritten as BD Code's own. What they say
about upstream's users, hosted services, runners, chats and programmes goes; the guidance that
still holds stays.

## 6. The cost, recorded

A weekly upstream merge now conflicts on every line that names one of the renamed names, and is
finished by re-running the rebrand tool. That is more than before rule 3.1 and far less than
renaming the source.
