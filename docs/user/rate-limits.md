# Rate limits

When a provider says “not now” before it has done any work, BD Code gives the same model a chance
to recover before it moves on. This is automatic for a turn; you can control how long it is willing
to wait in **Settings → Providers → Rate limits**.

BD Code waits with an increasing backoff between attempts. **Retries per turn** controls how many
same-model retries are allowed; the default is five, and setting it to zero turns them off. **Wait
at most** caps the total wait; the default is 120 seconds. A retry notice in the timeline names the
provider, the wait, and the attempt's progress. The user message stays one turn rather than
appearing again as a new message.

If the same model still cannot accept the turn, BD Code follows the configured [fallback model
chain](./fallback-models.md). A same-provider fallback switches models in the conversation; a
fallback on another provider moves the thread with its context. Fallbacks do not repeat a turn
that has already produced work.

A provider can also report a usage limit with a reset time. When usage-limit recovery is enabled
under [**Settings → Threads**](/settings/threads), the thread can resume itself at that reset time. This is separate from the short same-model backoff:
use **Rate limits** to change retries and waiting, and **Threads** to decide whether a limited
thread should resume later.
