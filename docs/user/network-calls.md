# Network calls BD Code makes

BD Code sends no product analytics, crash reports, traces, Clerk auth beacons, Expo OTA pings, or
background upstream catalog/price fetches anywhere. Nothing leaves your machine except the traffic
you or your tools explicitly initiate:

- **Provider traffic**: your prompts, replies, and file context go to the model providers you
  configure (Anthropic, OpenAI, local servers, and so on), under their own privacy policies.
- **Explicit update / release lookups**: if you explicitly trigger a provider CLI update check or
  open the update-track dialog, BD Code queries your configured npm registry.
- **Desktop app updates**: packaged builds from this fork embed no update feed; set
  `T3CODE_DISABLE_AUTO_UPDATE=1` to guarantee auto-update checks stay off even with a custom feed.

Diagnostics such as process CPU and memory history, server logs, the local
[trace log](./trace.md), and local crash logs stay on your devices until you copy or share them
yourself. The one exception is the trace export: if you enter a receiver address under
Settings → Diagnostics, BD Code sends that log's span records to that address and to nowhere
else, and stops when you clear it.
