/**
 * The steps of guide 9.5 (stage A) and 9.6 "Connect" (stage B), as data. Every Hermes command and
 * setting here was read in Hermes 0.23.2's `--help`, its source or its shipped documentation, not
 * tried on the owner's install: bd/specs/hermes-coordinator.md lists each with its source.
 */

export const SKILL_NAME = "bd-coordinator";
export const SERVER_NAME = "bdcode";
export const MARKER_FILE = ".bdcode-coordinator-kit.json";

/** Hermes home (`HERMES_HOME`), the profile's name and BD Code's environment address. No defaults. */
export interface KitArgs {
  readonly profile: string;
  readonly hermesHome: string;
  readonly bdcodeAddress: string;
  /** The `hermes` executable. A name is looked up on PATH, as BD Code launches it. */
  readonly hermes: string;
  readonly stage: "a" | "b" | "all";
  /** Send the MCP sign-in's token to a plain `http` address on another host. Off by default. */
  readonly allowPlainHttp: boolean;
}

/** What the pre-flight read. The plan is built from it, so a dry run shows what `--apply` would do. */
export interface KitState {
  readonly profile: "absent" | "ours" | "foreign";
  /** The URL of the existing `mcp_servers.bdcode` entry, or null when there is none. */
  readonly bdcodeServerUrl: string | null;
  /** `platforms.webhook.extra.public_url` of the profile, or null when it is not an HTTPS address. */
  readonly eventsPublicUrl: string | null;
}

export interface HermesCall {
  readonly argv: ReadonlyArray<string>;
}

/** `config get <key> --json` prints the effective value as one line of JSON, or exits 1. */
export interface Verify {
  readonly key: string;
  readonly equals: string;
}

export type Step =
  | { readonly kind: "note"; readonly id: string; readonly text: string }
  | {
      readonly kind: "hermes";
      readonly id: string;
      readonly title: string;
      readonly call: HermesCall;
      readonly verify?: Verify;
      /** Needs a terminal: OAuth opens a browser, and Hermes asks questions. */
      readonly interactive?: true;
    }
  | { readonly kind: "marker"; readonly id: string; readonly title: string }
  | { readonly kind: "install-skill"; readonly id: string; readonly title: string }
  | { readonly kind: "stop"; readonly id: string; readonly text: string };

export interface Plan {
  readonly steps: ReadonlyArray<Step>;
}

export const PROFILE_PATTERN = /^[a-z0-9]+$/;

const parseAddress = (address: string): URL | null => {
  try {
    const url = new URL(address);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || url.username !== "") {
      return null;
    }
    return url;
  } catch {
    return null;
  }
};

/** `http(s)://host[:port]` with an optional trailing slash, and nothing else. */
export const normaliseAddress = (address: string): string | null => {
  const url = parseAddress(address);
  return url === null ? null : `${url.protocol}//${url.host}`;
};

/** The hosts BD Code's own sign-in treats as loopback; a token sent to them does not leave the machine. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Hermes's MCP client (the Python SDK) attaches the sign-in's token without asking whether the
 * server is `https` or local, unlike the clients `docs/user/outside-agents.md` describes. So the kit
 * refuses a plain `http` address on another host unless the person allows it.
 */
export const needsPlainHttpConsent = (address: string): boolean => {
  const url = parseAddress(address);
  return url !== null && url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname);
};

/**
 * Only the thread tools, the board, the catalog and the read-only pull request tools. An allow-list,
 * so `pull_request_merge` is left out; Hermes applies `include` over `exclude`.
 */
export const BDCODE_TOOL_INCLUDE: ReadonlyArray<string> = [
  "orchestrator_capabilities",
  "t3_thread_launch",
  "t3_thread_wait",
  "t3_thread_read",
  "t3_thread_list",
  "t3_thread_search",
  "t3_thread_send",
  "t3_thread_interrupt",
  "t3_project_list",
  "board_post",
  "board_read",
  "board_channels",
  "pull_request_list",
  "pull_request_read",
  "ci_logs",
];

/**
 * `skills` is what puts the skill index and `skills.auto_load` in the prompt; `memory` is the
 * coordinator's notes. `no_mcp` keeps the profile's own servers out of ACP sessions: BD Code's tools
 * arrive with the ACP session and are always added. Nothing here runs commands or writes files:
 * `terminal`, `file`, `code_execution`, `delegation`, `web` and `browser` are left out.
 */
export const ACP_TOOLSETS: ReadonlyArray<string> = ["skills", "memory", "no_mcp"];

const json = (value: unknown) => JSON.stringify(value);

const hermes = (
  id: string,
  title: string,
  args: ReadonlyArray<string>,
  extra: { verify?: Verify; interactive?: true } = {},
): Step => ({ kind: "hermes", id, title, call: { argv: [...args] }, ...extra });

const note = (id: string, text: string): Step => ({ kind: "note", id, text });
const stop = (id: string, text: string): Step => ({ kind: "stop", id, text });

/** The `-p <profile>` form works for every subcommand, and `acp` strips it before its own parser. */
const inProfile = (profile: string, args: ReadonlyArray<string>) => ["-p", profile, ...args];

export const profilePath = (hermesHome: string, profile: string) =>
  `${hermesHome}/profiles/${profile}`;

/** What the kit leaves in a profile it made, so a later run knows it may change it. */
export const markerText = (profile: string, hermesHome: string) =>
  `${JSON.stringify({ kit: "bd/hermes/setup", profile, hermesHome }, null, 2)}\n`;

export const plan = (args: KitArgs, state: KitState): Plan => {
  const { profile } = args;
  const address = normaliseAddress(args.bdcodeAddress);
  const steps: Array<Step> = [
    note(
      "intro",
      `Hermes ${args.hermes}, home ${args.hermesHome}, profile ${profile}, BD Code ${args.bdcodeAddress}.`,
    ),
  ];
  if (!PROFILE_PATTERN.test(profile)) {
    return {
      steps: [...steps, stop("profile-name", "A profile name is lowercase letters and digits.")],
    };
  }
  if (address === null) {
    return {
      steps: [
        ...steps,
        stop(
          "address",
          "BD Code's address is http:// or https://, a host and an optional port, and nothing else, for example http://localhost:3773.",
        ),
      ],
    };
  }
  if (args.stage !== "a" && !args.allowPlainHttp && needsPlainHttpConsent(args.bdcodeAddress)) {
    return {
      steps: [
        ...steps,
        stop(
          "plain-http",
          "BD Code's address is plain http on another host, so Hermes would send the sign-in's token to it unencrypted. Use http://localhost:<port> when Hermes runs on BD Code's own machine, or an https address. Pass --allow-plain-http to send it anyway.",
        ),
      ],
    };
  }
  if (state.profile === "foreign") {
    return {
      steps: [
        ...steps,
        stop(
          "foreign",
          `A profile named ${profile} exists and this kit did not create it, so nothing was changed. Remove it yourself (hermes profile delete ${profile}) or choose another name.`,
        ),
      ],
    };
  }

  const mcpUrl = `${address}/mcp`;
  const toolInclude = json(BDCODE_TOOL_INCLUDE);
  steps.push(
    note(
      "gateway",
      "If a Hermes gateway is running for the current profile, it makes the new profile and starts serving it at once. That is Hermes's own behaviour; nothing else about the gateway changes.",
    ),
  );

  if (args.stage !== "b") {
    if (state.profile === "absent") {
      steps.push(
        hermes(
          "create",
          `Create the profile ${profile} with no bundled skills and no command alias`,
          ["profile", "create", profile, "--no-skills", "--no-alias"],
        ),
        {
          kind: "marker",
          id: "marker",
          title: `Write ${MARKER_FILE} so this kit knows the profile`,
        },
      );
    } else {
      steps.push(
        note("exists", `Profile ${profile} was made by this kit: its settings are checked again.`),
      );
    }
    steps.push(
      hermes(
        "acp-toolsets",
        "Over ACP, give the coordinator only the skills and memory toolsets, and none of the profile's own MCP servers",
        inProfile(profile, ["config", "set", "platform_toolsets.acp", json(ACP_TOOLSETS)]),
        { verify: { key: "platform_toolsets.acp", equals: json(ACP_TOOLSETS) } },
      ),
      hermes(
        "auto-load",
        `Load the ${SKILL_NAME} skill into every session`,
        inProfile(profile, ["config", "set", "skills.auto_load", json([SKILL_NAME])]),
        { verify: { key: "skills.auto_load", equals: json([SKILL_NAME]) } },
      ),
      hermes(
        "skill-approval",
        "Stage any skill write for a person's review",
        inProfile(profile, ["config", "set", "skills.write_approval", "true"]),
        { verify: { key: "skills.write_approval", equals: "true" } },
      ),
      {
        kind: "install-skill",
        id: "skill",
        title: `Install the reviewed ${SKILL_NAME} skill into the profile`,
      },
      note(
        "acp-command",
        "In BD Code: Settings > Providers > Add provider > Show more > Local ACP command.",
      ),
      note("acp-executable", `Executable: ${args.hermes}`),
      note("acp-arguments", `Arguments, one per row: -p   ${profile}   acp`),
      note(
        "settings",
        `In BD Code's userdata/settings.json set "hermesProfilePath" under "coordinator" to "${profilePath(args.hermesHome, profile)}". That turns on the skill check. If BD Code does not show "Started by" on the threads it starts, list the provider instance id under "providerInstanceIds" too.`,
      ),
      note(
        "first-thread",
        "Start a thread with the new provider in Supervised mode, ask it to call orchestrator_capabilities, and pin it.",
      ),
    );
  }

  if (args.stage === "a") return { steps };

  steps.push(
    note(
      "supervised",
      `Hermes connects to ${mcpUrl} and opens BD Code's sign-in page. Approve it at the Supervised level, under the name you want on "Started by". Hermes then lists the server's tools: press Enter. The next step narrows them.`,
    ),
  );
  if (state.bdcodeServerUrl === mcpUrl) {
    steps.push(note("mcp-exists", `mcp_servers.${SERVER_NAME} already points at ${mcpUrl}.`));
  } else {
    steps.push(
      hermes(
        "mcp-add",
        "Add BD Code as an OAuth MCP server",
        inProfile(profile, ["mcp", "add", SERVER_NAME, "--url", mcpUrl, "--auth", "oauth"]),
        {
          verify: { key: `mcp_servers.${SERVER_NAME}.url`, equals: json(mcpUrl) },
          interactive: true,
        },
      ),
    );
  }
  steps.push(
    hermes(
      "mcp-tools",
      "Allow only the thread, board and read-only pull request tools; pull_request_merge stays out",
      inProfile(profile, [
        "config",
        "set",
        `mcp_servers.${SERVER_NAME}.tools.include`,
        toolInclude,
      ]),
      { verify: { key: `mcp_servers.${SERVER_NAME}.tools.include`, equals: toolInclude } },
    ),
  );
  if (state.eventsPublicUrl === null) {
    steps.push(
      stop(
        "events",
        "MCP events stay off. Hermes receives them only by webhook: it needs platforms.webhook.enabled with an HTTPS platforms.webhook.extra.public_url in front of its webhook port (8644), a gateway running for this profile, and BD Code started with T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS naming that host unless it is public. Set those, then run this kit again with --stage b. Until then the coordinator waits on each thread it starts with t3_thread_wait.",
      ),
    );
  } else {
    steps.push(
      hermes(
        "events",
        `Deliver BD Code's events to ${state.eventsPublicUrl}`,
        inProfile(profile, ["config", "set", `mcp_servers.${SERVER_NAME}.events`, "true"]),
        { verify: { key: `mcp_servers.${SERVER_NAME}.events`, equals: "true" } },
      ),
      note(
        "done",
        "Run `hermes -p " +
          profile +
          " mcp test " +
          SERVER_NAME +
          "` to see the tools BD Code offers.",
      ),
    );
  }
  return { steps };
};
