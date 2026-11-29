# Fallback models

A fallback chain gives a turn another model to try when its provider cannot accept the request
before the turn has done any work. BD Code keeps the same user message and walks the models in the
order you choose, so a temporary capacity problem does not have to end the turn.

## Set a fallback chain

Open **Settings → Providers** and find **Fallback models**. Add a primary model, then choose its
fallback models in the order BD Code should try them. Each fallback is a complete provider and
model choice, so a chain can stay with one provider account, use another account, or move to
another provider.

BD Code records each attempt in the timeline. When a fallback succeeds, the thread continues with
that response. If the chain runs out, the thread keeps the last provider error instead of trying
forever.

## What changes in a thread

A fallback on the same provider account switches the model in the same conversation. Your saved
primary model stays the primary for the next turn. A fallback on another provider moves the thread
to that provider, carrying the conversation context with it; the thread then uses the fallback as
its saved model. [Context in portable handoffs](./portable-handoffs.md) explains how conversation
context travels when a provider cannot resume its own session.

BD Code does not fail over a user Stop, a full context, or a sign-in or authentication problem. It
also leaves a turn alone when the agent has already produced output, used a tool, or changed files:
trying another model could repeat work. A fallback whose provider is unavailable is skipped.

## Move back

If a thread moved to another provider, select the model you want in the thread's model picker to
move it back. A same-account fallback already returns to the primary model on the next turn, so it
does not need a manual move.

This fallback chain is different from the project-default **Fallback model** under **Source
control**: that setting only applies when a new thread is created.
