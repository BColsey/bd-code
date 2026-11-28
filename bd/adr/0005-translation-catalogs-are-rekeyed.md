# ADR-0005: Translation catalogs are rekeyed, never retranslated

## Status

Accepted, 2026-11-28.

## Context

The web, desktop and mobile apps translate their copy with General Translation. A catalog key is a
hash of the source text and its translation context, and each of ten locales keeps a translation
under that key. Renaming the product changed about 210 source strings, so their keys changed:
`vp run i18n:check`, which CI runs, reported every one of them stale in three apps.

The documented remedy is to regenerate the catalogs and translate the new keys in every locale.
That would have sent about two thousand translated strings back to English for a change that
alters one word.

## Decision

The rebrand tool moves each translation to its new key.

1. It writes the renamed sources first, then runs each app's own catalog generator into a
   temporary folder. That is the same offline scan `i18n:check` runs, so the new keys are exactly
   the ones CI expects.
2. Every committed key that is missing from the generated catalog needs a new one. It is paired
   with a new key by equal content. One English string can sit under several keys; those are
   paired in file order, and only when their translations agree in every locale.
3. The key is renamed in place in every locale file. The translations themselves are not touched.

A key can change without its text changing, because its context did. Pairing by "key missing from
the regenerated catalog" covers that; looking only at changed text does not.

## Consequences

- `i18n:check` passes after a rename, and no translation is lost. This was checked by comparing
  every locale's set of translated values before and after.
- The tool takes about a minute when catalogs are involved, because it runs three generators.
- A string upstream deleted has no new key. It is left for `gt generate` to prune.
- Two keys with the same text but different translations stop the tool. A person decides which is
  which.
