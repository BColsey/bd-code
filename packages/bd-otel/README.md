# @bdcode/otel

BD Code's optional OpenTelemetry export (`bd/specs/trace.md`). It posts the span records of the
local trace log to one receiver, as OTLP/JSON over HTTP, and does nothing until the server passes
a receiver address. There is no default endpoint, no header and no environment variable of its
own; the package has no `@opentelemetry/*` dependency, because Effect's own OTLP exporter speaks
the same protocol. The guard script allows `@opentelemetry/*` here and nowhere else, should a
later exporter need one.
