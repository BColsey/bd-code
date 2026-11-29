# Local-first text generation: refuse, or fall through?

Implementation guide: section 13, decision 5 (how prominent local models are). **Decided
2026-11-29: keep the refusal.** The owner's rule is that BD Code does whatever M3 Code does. This
note is the evidence that was put to the owner, kept because the behaviour is easy to mistake for
a bug.

## Decision, and what changed

The application code is untouched. The three tests in
`apps/server/src/textGeneration/CodexTextGeneration.test.ts` that upstream wrote for the old
behaviour now assert M3 Code's instead:

- The two preflight rows ("not installed, fallback disabled for project", "signed out, fallback
  failed") expect a failure whose message contains "No local model is ready for background
  writing", and no call to a provider.
- The review-guide test expects `failure.detail` to match "Review guides need a Codex or Claude
  instance, and no local one is ready", and no call to the text generator, both when a ready agent
  exists in the registry without being marked local and when no agent is registered at all.

The message under "Any provider" still tells the user to allow any provider, which they have
already done. It is M3 Code's message and stays unless the owner asks for a reword.

## The evidence that was put to the owner

Both are in `generate` in `apps/server/src/textGeneration/TextGeneration.ts`, around the
`else if (localPolicy || operation !== "generateReviewGuide") return yield* noLocalModel;` line.

1. **Background writing under "Any provider" when the requested provider cannot run and no fallback
   is usable.** Upstream T3 Code invoked the requested provider anyway, and the user saw that
   provider's own error (not installed, signed out). BD Code, through M3 Code, refuses with "No
   local model is ready for background writing. Set up a local model, or allow any provider in
   Settings, Models", although the user has already allowed any provider. `0413a4b938` (feat:
   background writing prefers local models) refused under the local policy and, under "any", only
   for review guides (`operation === "generateReviewGuide"`); its message says "Users who mark
   nothing keep the old behaviour", and `d8254dd171` the same day described "Any provider" as the
   way to keep writing. The condition became `operation !== "generateReviewGuide"` in Mia's
   upstream merge `3706c18951`, which brought the text-generator runner and the disabled-provider
   check into the same block. No test on either side pins "any" with an unusable requested
   provider: M3 Code's own "any" test uses a ready one. So this contradicts the "any" policy, but
   it is a change to a headline feature of the base.
2. **A review guide whose requested model is a text generator, when the only ready investigating
   agent is in the provider registry but not marked local.** Upstream fell back to that agent.
   Now, under the default policy, `fallbackTextGenerationModelSelection` considers only instances
   marked local (`inference: "local"`, or linked to an enabled inference server) or configured in
   `settings.providerInstances`, so the service refuses with "Review guides need a Codex or Claude
   instance, and no local one is ready". This is the design M3 Code chose, not a slip.

## What each option would have meant for a user

- **Fall through, as upstream did** (behaviour 1): under "Any provider", a title or commit
  message goes to the requested provider and fails with that provider's real error. The user is
  told what is wrong with the provider they picked, not about local models.
- **Keep the refusal**: under "Any provider", background writing stops with a message about local
  models and "allow any provider", which the user has already done. No call is made to a provider
  the service knows cannot run; the cost is a misleading message.
