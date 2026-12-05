import {
  type BoardChannel,
  type BoardDay,
  type BoardWorker,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";

/** The zone the browser shows dates in; the server counts its day bars in the same one. */
export const BOARD_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A day with messages keeps a visible bar even next to the busiest day. */
const MIN_BAR_HEIGHT = 0.08;

export interface BoardDayBar {
  readonly day: string;
  readonly messages: number;
  /** 0 to 1 of the chart's height; 0 for a day without messages. */
  readonly height: number;
}

export function boardDayBars(days: ReadonlyArray<BoardDay>): ReadonlyArray<BoardDayBar> {
  const busiest = days.reduce((most, day) => Math.max(most, day.messages), 0);
  return days.map(({ day, messages }) => ({
    day,
    messages,
    height: messages === 0 || busiest === 0 ? 0 : Math.max(messages / busiest, MIN_BAR_HEIGHT),
  }));
}

/** `YYYY-MM-DD` as the server counted it in its zone, as a UTC date the browser cannot re-date. */
function boardDayDate(day: string): Date | null {
  const [year, month, date] = day.split("-").map(Number);
  return year === undefined || month === undefined || date === undefined
    ? null
    : new Date(Date.UTC(year, month - 1, date));
}

/** The full date: the bar's tooltip and the text assistive technology reads. */
export function boardDayLabel(day: string, locale: string | undefined): string {
  const date = boardDayDate(day);
  return date === null
    ? day
    : date.toLocaleDateString(locale, {
        timeZone: "UTC",
        weekday: "short",
        month: "short",
        day: "numeric",
      });
}

/** The day of the month alone, which fits fourteen to a row on a phone; `Intl` writes its digits. */
export function boardDayNumber(day: string, locale: string | undefined): string {
  const date = boardDayDate(day);
  return date === null ? day : date.toLocaleDateString(locale, { timeZone: "UTC", day: "numeric" });
}

/** The thread a worker row opens: a thread of this environment, never an outside client. */
export function boardWorkerThread(
  worker: BoardWorker,
  environmentId: EnvironmentId,
): ScopedThreadRef | null {
  return worker.kind === "thread" && worker.threadId !== undefined
    ? scopeThreadRef(environmentId, worker.threadId)
    : null;
}

/** The channels a reader can filter by: the summary's, plus the one in the address if it is new. */
export function boardChannelOptions(
  channels: ReadonlyArray<BoardChannel>,
  selected: BoardChannel | null,
): ReadonlyArray<BoardChannel> {
  return selected !== null && !channels.includes(selected) ? [selected, ...channels] : channels;
}
