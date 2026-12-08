import { describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { mFallback } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import {
  formatHostedThreadLink,
  formatThreadLink,
  guessThreadLinkRef,
  hostedThreadLink,
  parseHostedThreadLink,
  parseThreadLinkHref,
  threadLinkCandidates,
  threadLinkRefs,
} from "./threadLinks.ts";
import { LEGACY_THREAD_LINK_PROTOCOL } from "./legacyThreadLink.ts";
import { relabelThreadLinks } from "./threadLinksCopy.ts";

const ref = (environmentId: string, threadId = "chat-1") => ({
  environmentId: EnvironmentId.make(environmentId),
  threadId: ThreadId.make(threadId),
});
const v1 = (threadId: string) => ({ environmentId: null, threadId: ThreadId.make(threadId) });
const local = EnvironmentId.make("local");
const titlesIn =
  (titles: Record<string, Record<string, string>>) =>
  ({ environmentId, threadId }: ScopedThreadRef) =>
    titles[environmentId]?.[threadId];
const japanese: MFunctionType = (encodedMsg, options) => {
  const english = mFallback(encodedMsg, options);
  return (
    english === "Thread no longer available" ? "スレッドは利用できなくなりました" : english
  ) as typeof english;
};

describe("thread link destinations", () => {
  it("names a v1 link's thread in the message's environment, as written and then decoded", () => {
    expect(threadLinkCandidates(v1("provider%3A1"), local)).toEqual([
      ref("local", "provider%3A1"),
      ref("local", "provider:1"),
    ]);
  });

  it("opens the unique matching chat in another environment for a v1 link", () => {
    const destination = ref("remote");
    expect(guessThreadLinkRef(v1("chat-1"), [ref("local", "other-chat"), destination])).toEqual(
      destination,
    );
  });

  it("opens a v2 link only in its own environment", () => {
    const there = ref("there", "a%3A1");
    expect(threadLinkCandidates(there, local)).toEqual([there, ref("there", "a:1")]);
    expect(guessThreadLinkRef(there, [ref("elsewhere", "a%3A1"), ref("elsewhere", "a:1")])).toBe(
      null,
    );
  });

  it("leaves ambiguous or missing destinations unresolved", () => {
    const link = v1("provider%3A1");
    const literal = ref("remote", "provider%3A1");
    const decoded = ref("remote", "provider:1");
    expect(
      guessThreadLinkRef(link, [literal, ref("other-remote", literal.threadId), decoded]),
    ).toBeNull();
    expect(guessThreadLinkRef(link, [decoded, ref("other-remote", decoded.threadId)])).toBeNull();
    expect(guessThreadLinkRef(link, [ref("remote", "other-chat")])).toBeNull();
  });
});

describe("thread links", () => {
  it("takes the ids verbatim, percent escapes included", () => {
    expect(parseThreadLinkHref("bd-thread://v1/mcp:1234")).toEqual(v1("mcp:1234"));
    expect(parseThreadLinkHref("bd-thread://v1/thread:delegated-task:mcp%3A1")).toEqual(
      v1("thread:delegated-task:mcp%3A1"),
    );
    expect(parseThreadLinkHref("bd-thread://v2/env-1/thread:a/b%3A1")).toEqual(
      ref("env-1", "thread:a/b%3A1"),
    );
  });

  it("rejects other links and an empty id", () => {
    expect(parseThreadLinkHref("https://example.com")).toBeNull();
    expect(parseThreadLinkHref("bd-thread://v1/")).toBeNull();
    expect(parseThreadLinkHref("bd-thread://v1/ ")).toBeNull();
    expect(parseThreadLinkHref("bd-thread://v2/env-1")).toBeNull();
    expect(parseThreadLinkHref("bd-thread://v2/env-1/")).toBeNull();
    expect(parseThreadLinkHref("bd-thread://v2//chat-1")).toBeNull();
  });

  it("resolves a percent-encoded id when the id as written names no thread", () => {
    const title = titlesIn({ local: { "thread:project:1": "Decoded", "provider%3A1": "Literal" } });
    expect(
      relabelThreadLinks(
        "[a](bd-thread://v1/thread%3Aproject%3A1) [b](bd-thread://v1/provider%3A1)",
        local,
        title,
      ),
    ).toBe("[Decoded](bd-thread://v1/thread:project:1) [Literal](bd-thread://v1/provider%3A1)");
    const untitled = titlesIn({ local: { "a%3A1": "", "a:1": "Other" } });
    expect(relabelThreadLinks("[Kept](bd-thread://v1/a%3A1)", local, untitled)).toBe(
      "[Kept](bd-thread://v1/a%3A1)",
    );
  });

  it("titles a v2 link from its own environment and writes it with that title", () => {
    const title = titlesIn({ local: { t1: "Here" }, there: { t1: "There" } });
    expect(
      relabelThreadLinks(
        "<bd-thread://v2/there/t1> and [old](bd-thread://v2/local/t1)",
        local,
        title,
      ),
    ).toBe("[There](bd-thread://v2/there/t1) and [Here](bd-thread://v2/local/t1)");
  });

  it("reads an angle-bracketed destination as the labeled link, not an autolink", () => {
    const title = titlesIn({ local: { t1: "Here" }, there: { t1: "There" } });
    expect(
      relabelThreadLinks(
        "[old](<bd-thread://v2/there/t1>) and [older](<bd-thread://v2/local/t1>)",
        local,
        title,
      ),
    ).toBe("[There](bd-thread://v2/there/t1) and [Here](bd-thread://v2/local/t1)");
    expect(
      relabelThreadLinks("[Kept label](<bd-thread://v2/local/t1>)", local, () => undefined),
    ).toBe("Kept label");
    expect(threadLinkRefs("[a](<bd-thread://v2/there/t2>)", local)).toEqual([ref("there", "t2")]);
    for (const threadId of ["mcp:launch:qa(1)", "mcp:launch:qa)"]) {
      const thread = ref("there", threadId);
      const link = formatThreadLink(thread, "Original");
      expect(link).toBe(`[Original](<bd-thread://v2/there/${threadId}>)`);
      expect(threadLinkRefs(link, local)).toEqual([thread]);
      expect(relabelThreadLinks(link, local, () => "Renamed")).toBe(
        `[Renamed](<bd-thread://v2/there/${threadId}>)`,
      );
      expect(relabelThreadLinks(link, local, () => undefined)).toBe("Original");
    }
  });

  it("turns a v2 link it cannot resolve into plain text, never the raw link", () => {
    expect(
      relabelThreadLinks(
        "<bd-thread://v2/there/t1>, <bd-thread://v2/local/t1>, [Old title](bd-thread://v2/there/t1)",
        local,
        () => undefined,
      ),
    ).toBe("Thread on another machine, Thread no longer available, Old title");
    expect(relabelThreadLinks("[Old](bd-thread://v1/t1)", local, () => undefined)).toBe(
      "[Old](bd-thread://v1/t1)",
    );
    expect(relabelThreadLinks("See <bd-thread://v1/gone>", local, () => undefined, japanese)).toBe(
      "See スレッドは利用できなくなりました",
    );
  });

  it("leaves links inside code spans and fences as written", () => {
    const markdown = [
      "Live [old](bd-thread://v1/t1), literal `[old](bd-thread://v1/t1)`.",
      "```md",
      "<bd-thread://v2/local/t1>",
      "```",
      "After <bd-thread://v2/local/t1>",
    ].join("\n");
    expect(relabelThreadLinks(markdown, local, () => "New")).toBe(
      [
        "Live [New](bd-thread://v1/t1), literal `[old](bd-thread://v1/t1)`.",
        "```md",
        "<bd-thread://v2/local/t1>",
        "```",
        "After [New](bd-thread://v2/local/t1)",
      ].join("\n"),
    );
  });

  it("lists the threads a message's links can name, outside code", () => {
    expect(
      threadLinkRefs(
        "<bd-thread://v2/there/t1> [a](bd-thread://v1/t%3A2) `<bd-thread://v2/code/t3>`",
        local,
      ),
    ).toEqual([ref("there", "t1"), ref("local", "t%3A2"), ref("local", "t:2")]);
  });

  it("lists a message's thread links on runtimes whose matchAll omits named groups, such as Hermes", () => {
    const matchAll = String.prototype.matchAll;
    using _hermes = vi.spyOn(String.prototype, "matchAll").mockImplementation(function (
      this: string,
      regexp: RegExp,
    ) {
      return matchAll.call(this, regexp).map((match) => {
        delete match.groups;
        return match;
      });
    });
    expect(threadLinkRefs("<bd-thread://v2/local/t1> [a](bd-thread://v2/there/t2)", local)).toEqual(
      [ref("local", "t1"), ref("there", "t2")],
    );
  });

  it("writes a titleless autolink that opens that exact thread", () => {
    const link = formatThreadLink(ref("env-1", "thread:delegated-task:mcp%3A1"));
    expect(link).toBe("<bd-thread://v2/env-1/thread:delegated-task:mcp%3A1>");
    expect(parseThreadLinkHref(link.slice(1, -1))).toEqual(
      ref("env-1", "thread:delegated-task:mcp%3A1"),
    );
  });

  it("opens a stored link in the legacy scheme and writes it back in BD Code's", () => {
    const legacy = `${LEGACY_THREAD_LINK_PROTOCOL}://`;
    expect(parseThreadLinkHref(`${legacy}v1/mcp:1234`)).toEqual(v1("mcp:1234"));
    expect(parseThreadLinkHref(`${legacy}v2/env-1/t1`)).toEqual(ref("env-1", "t1"));
    const stored = `<${legacy}v2/there/t1> [a](${legacy}v1/t2)`;
    expect(threadLinkRefs(stored, local)).toEqual([ref("there", "t1"), ref("local", "t2")]);
    const title = titlesIn({ local: { t2: "Two" }, there: { t1: "One" } });
    expect(relabelThreadLinks(stored, local, title)).toBe(
      "[One](bd-thread://v2/there/t1) [Two](bd-thread://v1/t2)",
    );
  });

  it("formats a label that would otherwise break the Markdown link", () => {
    expect(formatThreadLink(ref("e", "t1"), "Fix [ci] \\ build")).toBe(
      "[Fix ci build](bd-thread://v2/e/t1)",
    );
    expect(formatThreadLink(ref("e", "t1"), " ] ")).toBe("<bd-thread://v2/e/t1>");
  });
});

describe("hosted thread links", () => {
  const origin = "https://env.example.test";

  it("escapes every id character a sentence or path could claim, and reads it back", () => {
    const thread = ref("env.1", "thread:delegated/mcp%3A1.");
    const link = hostedThreadLink(thread, origin);
    expect(link).toBe("https://env.example.test/threads/env%2E1/thread%3Adelegated%2Fmcp%253A1%2E");
    expect(parseHostedThreadLink(link, origin)).toEqual(thread);
    expect(parseHostedThreadLink(link, "https://other.example.test")).toBeNull();
  });

  it("copies a thread link that names no host when there is no web app to link through", () => {
    expect(formatHostedThreadLink(ref("e", "t1"), "Fix [ci]")).toBe(
      "[Fix ci](bd-thread://v2/e/t1)",
    );
    expect(formatHostedThreadLink(ref("e", "t1"), " ")).toBe("<bd-thread://v2/e/t1>");
  });

  it("reads only a bare thread path on its own origin", () => {
    expect(parseHostedThreadLink(`${origin}/threads/env-1/thread-1`, origin)).toEqual(
      ref("env-1", "thread-1"),
    );
    expect(parseHostedThreadLink(`${origin}/threads/env-1/thread-1?prompt=go`, origin)).toBeNull();
    expect(parseHostedThreadLink(`${origin}/threads/env-1/thread-1/extra`, origin)).toBeNull();
    expect(parseHostedThreadLink(`${origin}/threads/env-1`, origin)).toBeNull();
    expect(parseHostedThreadLink(`${origin}/env-1/thread-1`, origin)).toBeNull();
    expect(parseHostedThreadLink("https://evil.test/threads/env-1/thread-1", origin)).toBeNull();
  });

  it("writes a copied link a reader can follow, labeled when it has a title", () => {
    expect(formatHostedThreadLink(ref("e", "t1"), "Fix [ci]", origin)).toBe(
      "[Fix ci](https://env.example.test/threads/e/t1)",
    );
    expect(formatHostedThreadLink(ref("e", "t1"), " ", origin)).toBe(
      "https://env.example.test/threads/e/t1",
    );
  });

  it("leaves a web app's thread link as an ordinary link, in every Markdown form", () => {
    const hosted = "https://hosted.example.test/threads/there/t1";
    const title = titlesIn({ there: { t1: "There" } });
    expect(parseThreadLinkHref(hosted)).toBeNull();
    for (const markdown of [
      `See ${hosted}.`,
      `[old](${hosted})`,
      `<${hosted}>`,
      `[Example](https://example.com/?next=${hosted})`,
      `(${hosted}) **${hosted}**`,
      `\\[old](${hosted})`,
      "\\[old](bd-thread://v2/there/t1) \\<bd-thread://v2/there/t1>",
    ]) {
      expect(relabelThreadLinks(markdown, local, title)).toBe(markdown);
      expect(threadLinkRefs(markdown, local)).toEqual([]);
    }
  });
});
