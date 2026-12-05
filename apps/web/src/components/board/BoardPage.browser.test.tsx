import {
  type BoardChannelSummary,
  type BoardMessage,
  type BoardSummary,
  type BoardWorkerSummary,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { BoardPage } from "./BoardPage";

const ENVIRONMENT = EnvironmentId.make("env-board");
const THREAD = ThreadId.make("thread-1");

function message(sequence: number, text: string, channel = "general"): BoardMessage {
  return {
    sequence,
    channel,
    text,
    postedAt: "2026-12-05T10:00:00.000Z",
    worker: { id: 1, kind: "thread", name: "Api worker", threadId: THREAD },
  };
}

const API_WORKER: BoardWorkerSummary = {
  worker: { id: 1, kind: "thread", name: "Api worker", threadId: THREAD },
  messages: 4,
  lastSequence: 5,
  lastPostedAt: "2026-12-05T10:00:00.000Z",
};
const HERMES: BoardWorkerSummary = {
  worker: { id: 2, kind: "client", name: "Hermes" },
  messages: 1,
  lastSequence: 3,
  lastPostedAt: "2026-12-04T10:00:00.000Z",
};

function summary(overrides: Partial<BoardSummary> = {}): BoardSummary {
  return {
    totals: { messages: 5, channels: 2, workers: 2 },
    days: Array.from({ length: 14 }, (_, index) => ({
      day: `2026-12-${String(index + 1).padStart(2, "0")}`,
      messages: index % 3,
    })),
    channels: [
      {
        channel: "general",
        messages: 4,
        lastSequence: 5,
        lastPostedAt: "2026-12-05T10:00:00.000Z",
      },
      {
        channel: "ops",
        messages: 1,
        lastSequence: 3,
        lastPostedAt: "2026-12-04T10:00:00.000Z",
      },
    ] satisfies ReadonlyArray<BoardChannelSummary>,
    workers: [API_WORKER, HERMES],
    ...overrides,
  };
}

const MESSAGES = [
  message(5, "Checkout migrated, you can start on the UI"),
  message(4, "Cold cart cache fails the checkout test"),
  message(3, "Hermes: status report posted", "ops"),
];

interface FeedQuery {
  readonly data: {
    readonly messages: ReadonlyArray<BoardMessage>;
    readonly hasMore: boolean;
  } | null;
  readonly error: string | null;
  readonly isPending: boolean;
  readonly isSuccess: boolean;
  readonly dataUpdatedAt: number;
  readonly failure: null;
  readonly refresh: () => void;
  readonly loadingOlder: boolean;
  readonly loadOlder: (() => Promise<"Success" | "Failure" | undefined>) | null;
}

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const notify = () => {
  for (const listener of Array.from(listeners)) listener();
};

const navigate = vi.fn();
const refreshSummary = vi.fn();
const refreshFeed = vi.fn();
const loadOlder = vi.fn<() => Promise<"Success" | "Failure" | undefined>>();
let summaryReads = 0;

const state = {
  search: {} as { channel?: string; env?: string },
  summary: null as unknown,
  feed: null as unknown,
  access: { granted: true, denied: false },
};

function feed(
  messages: ReadonlyArray<BoardMessage>,
  hasMore: boolean,
  overrides: Partial<FeedQuery> = {},
): FeedQuery {
  return {
    data: { messages, hasMore },
    error: null,
    isPending: false,
    isSuccess: true,
    dataUpdatedAt: 1,
    failure: null,
    refresh: refreshFeed,
    loadingOlder: false,
    loadOlder,
    ...overrides,
  };
}

function failed(error: string): unknown {
  return {
    data: null,
    error,
    isPending: false,
    isSuccess: false,
    dataUpdatedAt: 0,
    failure: new Error(error),
    refresh: refreshSummary,
  };
}

/** Module state a `vi.mock` factory reads is reset here, at the top of each test. */
function setup(input: {
  readonly summary?: unknown;
  readonly feed?: unknown;
  readonly access?: { granted: boolean; denied: boolean };
  readonly search?: { channel?: string; env?: string };
}) {
  navigate.mockReset();
  refreshSummary.mockReset();
  refreshFeed.mockReset();
  loadOlder.mockReset();
  loadOlder.mockResolvedValue("Success");
  summaryReads = 0;
  listeners.clear();
  state.search = input.search ?? {};
  state.summary = input.summary ?? {
    data: summary(),
    error: null,
    isPending: false,
    isSuccess: true,
    dataUpdatedAt: 1,
    failure: null,
    refresh: refreshSummary,
  };
  state.feed = input.feed ?? feed(MESSAGES, false);
  state.access = input.access ?? { granted: true, denied: false };
}

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useSearch: () => useSyncExternalStore(subscribe, () => state.search),
  useNavigate: () => navigate,
}));
vi.mock("~/state/board", () => ({
  useBoardSummary: () => {
    summaryReads += 1;
    return useSyncExternalStore(subscribe, () => state.summary);
  },
  useBoardFeed: () => useSyncExternalStore(subscribe, () => state.feed),
  useBoardAccess: () => useSyncExternalStore(subscribe, () => state.access),
  boardFeedTarget: (environmentId: EnvironmentId, channel: string | null) => ({
    environmentId,
    input: channel === null ? {} : { channel },
  }),
  readBoardChannelFilter: () => null,
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => ENVIRONMENT,
  useConnectedEnvironmentIds: () => [ENVIRONMENT],
  useEnvironments: () =>
    ({
      environments: [{ environmentId: ENVIRONMENT, label: "Board env" }],
    }) as never,
}));

/** The nearest ancestor that scrolls vertically: `overflow-y` auto or scroll with more content than fits. */
function nearestScroller(element: Element): HTMLElement | null {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (!(node instanceof HTMLElement)) continue;
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight)
      return node;
  }
  return null;
}

/** At 390×844: the summary and the feed are one column the reader scrolls, so no table is clipped. */
async function expectPhoneWidthReachesTheTables(screen: Awaited<ReturnType<typeof render>>) {
  const workers = screen.getByRole("heading", { level: 2, name: "Workers" });
  const feed = screen.getByRole("heading", { level: 2, name: "Feed" });
  // Both headings scroll in the page's own scroller: neither section scrolls inside a shorter box.
  const scroller = nearestScroller(workers.element());
  expect(scroller).toBe(nearestScroller(feed.element()));
  expect(scroller!.getBoundingClientRect().height).toBeGreaterThan(window.innerHeight * 0.8);
  // Scrolling the page brings the Workers heading into view, uncovered by the feed.
  workers.element().scrollIntoView({ block: "center" });
  const rect = workers.element().getBoundingClientRect();
  expect(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)).toBe(
    workers.element(),
  );
  const channels = screen.getByRole("heading", { level: 2, name: "Channels" });
  channels.element().scrollIntoView({ block: "center" });
  const channelRect = channels.element().getBoundingClientRect();
  expect(
    document.elementFromPoint(
      channelRect.left + channelRect.width / 2,
      channelRect.top + channelRect.height / 2,
    ),
  ).toBe(channels.element());
}

describe("BoardPage", () => {
  it("at phone width scrolls the tables and the feed as one column, with data", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 844);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    setup({});
    await using screen = await render(<BoardPage />, { router: "/board" });
    await expectPhoneWidthReachesTheTables(screen);
    screen
      .getByRole("button", { name: "Api worker" })
      .element()
      .scrollIntoView({ block: "center" });
    await expect.element(screen.getByRole("button", { name: "#ops" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Api worker" })).toBeVisible();
  });

  it("at phone width scrolls the tables and the feed as one column, when empty", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 844);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    setup({
      summary: {
        data: summary({
          totals: { messages: 0, channels: 0, workers: 0 },
          days: [],
          channels: [],
          workers: [],
        }),
        error: null,
        isPending: false,
        isSuccess: true,
        dataUpdatedAt: 1,
        failure: null,
        refresh: refreshSummary,
      },
      feed: feed([], false),
    });
    await using screen = await render(<BoardPage />, { router: "/board" });
    await expectPhoneWidthReachesTheTables(screen);
    screen.getByText("No workers yet").element().scrollIntoView({ block: "center" });
    await expect.element(screen.getByText("No channels yet")).toBeVisible();
    await expect.element(screen.getByText("No workers yet")).toBeVisible();
    screen.getByText("Nothing posted yet").element().scrollIntoView({ block: "center" });
    await expect.element(screen.getByText("Nothing posted yet")).toBeVisible();
  });

  it("shows the statistics, the two-week bars, the channel and worker tables and the feed", async () => {
    setup({});
    await using screen = await render(<BoardPage />, { router: "/board" });
    await expect.element(screen.getByRole("heading", { level: 1, name: "Board" })).toBeVisible();
    const statistics = screen.getByRole("region", { name: "Board statistics" });
    expect(statistics.element().textContent).toContain("Messages5");
    expect(statistics.element().textContent).toContain("Channels2");
    expect(statistics.element().textContent).toContain("Workers2");
    // The chart sums its own days: the fixture's fourteen hold 13 messages.
    const chart = screen.getByRole("img", { name: "13 messages in the last 14 days" });
    await expect.element(chart).toBeInTheDocument();
    expect(chart.element().children).toHaveLength(14);
    // Heights come from the counts and never animate.
    expect(chart.element().querySelectorAll("[style*=height]")).toHaveLength(14);
    expect(chart.element().querySelector("[class*=animate]")).toBeNull();
    await expect.element(screen.getByRole("button", { name: "#general" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "#ops" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Api worker" })).toBeVisible();
    // An outside client is a row with its kind, not a link.
    expect(screen.getByRole("row", { name: /Hermes/ }).element().textContent).toContain(
      "HermesClient1",
    );
    await expect
      .element(screen.getByText("Checkout migrated, you can start on the UI"))
      .toBeVisible();
    await expect.element(screen.getByText("Cold cart cache fails the checkout test")).toBeVisible();
    await expect.element(screen.getByText("Start of the board")).toBeVisible();
    await expect.element(screen.getByText("3 messages")).toBeVisible();
  });

  it("labels each bar with its day of the month, unclipped at phone and desktop widths, and the full date on hover", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    setup({});
    await using screen = await render(<BoardPage />, { router: "/board" });
    const days = screen.getByRole("list", { name: "Days" });
    let labels: HTMLElement[] = [];
    for (const width of [390, 1280]) {
      await page.viewport(width, 800);
      labels = Array.from(
        days.element().querySelectorAll<HTMLElement>("li [data-slot='tooltip-trigger']"),
      );
      expect(labels).toHaveLength(14);
      for (const label of labels) {
        // Not clipped: the text fits its box, so nothing is hidden behind an ellipsis.
        expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
      }
    }
    // Fourteen weekday names did not fit; the day of the month does, written by Intl.
    expect(labels.map((label) => label.textContent)).toEqual(
      Array.from({ length: 14 }, (_, index) => String(index + 1)),
    );
    // The full date and count is what assistive technology reads for the day, and what hover shows.
    expect(days.element().querySelector("li")!.textContent).toContain("Tue, Dec 1: 0 messages");
    await userEvent.hover(labels[13]!);
    await expect.element(page.getByText("Mon, Dec 14: 1 message")).toBeVisible();
  });

  it("shows the empty state when nothing is posted", async () => {
    setup({
      summary: {
        data: summary({
          totals: { messages: 0, channels: 0, workers: 0 },
          days: [],
          channels: [],
          workers: [],
        }),
        error: null,
        isPending: false,
        isSuccess: true,
        dataUpdatedAt: 1,
        failure: null,
        refresh: refreshSummary,
      },
      feed: feed([], false),
    });
    await using screen = await render(<BoardPage />, { router: "/board" });
    await expect.element(screen.getByText("Nothing posted yet")).toBeVisible();
    await expect.element(screen.getByText("No channels yet")).toBeVisible();
    await expect.element(screen.getByText("No workers yet")).toBeVisible();
    expect(screen.getByRole("region", { name: "Board statistics" }).element().textContent).toBe(
      "Messages0Channels0Workers0",
    );
    await expect.element(screen.getByRole("button", { name: "Older" })).not.toBeInTheDocument();
  });

  it("shows a read failure with a retry that reads again", async () => {
    setup({
      summary: failed("The board could not be read."),
      feed: feed([], false, { data: null, error: "The board could not be read." }),
    });
    await using screen = await render(<BoardPage />, { router: "/board" });
    await expect.element(screen.getByText("Could not load the board").first()).toBeVisible();
    await expect.element(screen.getByText("The board could not be read.").first()).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }).first());
    expect(refreshSummary).toHaveBeenCalledTimes(1);
  });

  it("says the connection may not read the board, without a retry", async () => {
    setup({ access: { granted: false, denied: true } });
    await using screen = await render(<BoardPage />, { router: "/board" });
    await expect.element(screen.getByText("No access to the board")).toBeVisible();
    await expect
      .element(screen.getByText("This connection needs orchestration:read to read the board."))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("adds a post that arrives live without rendering the statistics again", async () => {
    setup({});
    await using screen = await render(<BoardPage />, { router: "/board" });
    await expect.element(screen.getByText("Migration done")).not.toBeInTheDocument();
    const readsBefore = summaryReads;
    state.feed = feed([message(6, "Migration done"), ...MESSAGES], true);
    notify();
    await vi.waitFor(() =>
      expect(screen.getByText("Migration done").element().textContent).toBe("Migration done"),
    );
    // The page and its statistics did not render again: only the feed reads the new value.
    expect(summaryReads).toBe(readsBefore);
    await expect.element(screen.getByRole("button", { name: "Older" })).toBeVisible();
    await expect.element(screen.getByText("Start of the board")).not.toBeInTheDocument();
  });

  it("filters the feed by the channel in the address, and a channel row changes the filter", async () => {
    setup({ search: { channel: "ops" }, feed: feed([], false) });
    await using screen = await render(<BoardPage />, { router: "/board" });
    await expect.element(screen.getByText("Nothing has been posted to #ops yet.")).toBeVisible();
    expect(
      screen.getByRole("combobox", { name: "Channel filter" }).element().textContent,
    ).toContain("#ops");
    // Keyboard: the channel row is a toggle button.
    screen.getByRole("button", { name: "#general" }).element().focus();
    await userEvent.keyboard("{Enter}");
    expect(navigate).toHaveBeenCalledWith({
      to: "/board",
      search: { channel: "general" },
      replace: true,
    });
  });

  it("pages backwards through history on demand and says where the board starts", async () => {
    setup({ feed: feed(MESSAGES.slice(0, 2), true) });
    await using screen = await render(<BoardPage />, { router: "/board" });
    await expect.element(screen.getByText("Hermes: status report posted")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Older" }));
    expect(loadOlder).toHaveBeenCalledTimes(1);
    state.feed = feed(MESSAGES, false);
    notify();
    await vi.waitFor(() =>
      expect(screen.getByText("Start of the board").element().textContent).toBe(
        "Start of the board",
      ),
    );
    await expect.element(screen.getByText("Hermes: status report posted")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Older" })).not.toBeInTheDocument();
  });

  it("keeps the feed and says so when the older page could not be read", async () => {
    setup({ feed: feed(MESSAGES.slice(0, 2), true) });
    loadOlder.mockResolvedValue("Failure");
    await using screen = await render(<BoardPage />, { router: "/board" });
    await userEvent.click(screen.getByRole("button", { name: "Older" }));
    await vi.waitFor(() =>
      expect(screen.getByText("Older messages could not be loaded.").element()).toBeTruthy(),
    );
    await expect.element(screen.getByRole("button", { name: "Older" })).toBeVisible();
  });

  it("opens a worker's thread from its row", async () => {
    setup({});
    await using screen = await render(<BoardPage />, { router: "/board" });
    await userEvent.click(screen.getByRole("button", { name: "Api worker" }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT, threadId: THREAD },
    });
    // An outside client has no thread to open.
    await expect.element(screen.getByRole("button", { name: "Hermes" })).not.toBeInTheDocument();
  });

  it("renders hostile board text as literal characters", async () => {
    const hostile =
      '<img src=x onerror="alert(1)"> **bold** [link](https://evil.test) https://evil.test <script>alert(2)</script> <a href="https://evil.test">click</a>';
    setup({
      feed: feed(
        [
          {
            ...message(7, hostile),
            worker: { id: 9, kind: "thread", name: "<b>Evil</b>", threadId: THREAD },
          },
          ...MESSAGES,
        ],
        false,
      ),
    });
    await using screen = await render(<BoardPage />, { router: "/board" });
    await expect.element(screen.getByText("<b>Evil</b>", { exact: true })).toBeVisible();
    const row = screen.container.querySelector("[data-board-sequence='7']");
    const text = row?.querySelector("p");
    // One text node holding exactly what was posted: no element, link or image came out of it.
    expect(text?.textContent).toBe(hostile);
    expect(text?.children).toHaveLength(0);
    expect(row?.querySelector("img, script, b, a")).toBeNull();
    expect(screen.container.querySelector("[onerror]")).toBeNull();
    expect(screen.container.querySelector('a[href*="evil"]')).toBeNull();
  });
});
