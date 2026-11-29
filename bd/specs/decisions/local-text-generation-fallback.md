# Local-first text generation: refuse, or fall through?

Implementation guide: section 13, open decision 5 (how prominent local models are). The owner
has not decided, so the three tests this affects are skipped in
`apps/server/src/textGeneration/CodexTextGeneration.test.ts` rather than rewritten. This note is
the evidence for that decision, not a recommendation.

## The two behaviours at stake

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

## What each option means for a user

- **Fall through, as upstream did** (behaviour 1): under "Any provider", a title or commit
  message goes to the requested provider and fails with that provider's real error. The user is
  told what is wrong with the provider they picked, not about local models.
- **Keep the refusal**: under "Any provider", background writing stops with a message about local
  models and "allow any provider", which the user has already done. No call is made to a provider
  the service knows cannot run; the cost is a misleading message.

## Once it is decided

- **Fall through:** in `TextGeneration.ts`, make the refusal at that `else if` hold only under the
  local policy, or restore `0413a4b938`'s `operation === "generateReviewGuide"`; keep the
  disabled-provider and text-generator refusals that follow it. Delete `REFUSED_BY_LOCAL_FIRST_ROUTING`
  and `LOCAL_FIRST_REFUSAL` in the test; the two rows pass as written. For behaviour 2, either
  mark the test's Claude local, configure it in `settings.providerInstances`, or let review guides
  consider registry instances; then delete `REVIEW_GUIDE_LOCAL_ONLY`.
- **Keep the refusal:** in the test, expect `Exit.isFailure` with "No local model is ready for
  background writing" and no calls for the two rows (fold them into the "disabled, fallback
  disabled for project" branch); expect the review guide test's `failure.detail` to match "Review
  guides need a Codex or Claude instance, and no local one is ready", and drop its `calls`
  assertion. Delete the skip constants. Consider rewording the "any"-policy message, which tells
  the user to do what they have already done.

Either way, record the outcome in guide section 13, item 5. The review-guide test's second half
(no agent ready: "Review guides need a coding agent that can read the checkout") is unaffected
and passes today.
