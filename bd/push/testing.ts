/**
 * Test support for the senders: records every log entry and span, so a test can prove that no
 * secret reached telemetry.
 */
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import * as Tracer from "effect/Tracer";

export const captureTelemetry = () => {
  const entries: Array<Logger.Options<unknown>> = [];
  const spans: Array<Tracer.NativeSpan> = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  const layer = Layer.mergeAll(
    Logger.layer([Logger.make((entry) => entries.push(entry))], { mergeWithExisting: false }),
    Layer.succeed(References.MinimumLogLevel, "All"),
    Layer.succeed(Tracer.Tracer, tracer),
  );
  /** Everything the loggers and the spans recorded, as one text. */
  const recorded = (): string =>
    [
      ...entries.map((entry) => `${entry.logLevel} ${Logger.formatLogFmt.log(entry)}`),
      ...spans.flatMap((span) => [
        span.name,
        ...Array.from(span.attributes.values(), String),
        ...(span.status._tag === "Ended" && Exit.isFailure(span.status.exit)
          ? [Cause.pretty(span.status.exit.cause)]
          : []),
      ]),
    ].join("\n");
  return { layer, recorded };
};
