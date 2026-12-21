# Brand icons

`brand/` holds the kit's lockups for the README: `lockup-dark.svg` for light color schemes and
`lockup-light.svg` for dark ones. The icons below are generated from `bd/brand/` (ADR-0006).

> **The tracked PNG and ICO files here no longer match what the three Icon Composer projects
> (`dev/`, `nightly/` and `prod/` `app-icon.icon`) would export.** Those projects still hold upstream's
> artwork and cannot be authored on Linux. Until they are redrawn from the kit on a Mac,
> `vp run icons:check` fails on a Mac, and the macOS and iOS builds must not be distributed: an
> iOS build takes its App Store icon from the projects, so it would ship upstream's, and a macOS build
> would ship the stand-in described below.

## Sources and the generator

The brand kit under `bd/brand/` is the source of truth for every icon the build takes. Its
`README.md` carries the rules: use the files as they are, scale whole images, never crop or
recolour. `bd/brand/generate.mjs` writes, from it:

- For each channel in `assets/`: the web favicon set, the iOS and Linux 1024 PNGs, the Windows
  `.ico` and the macOS PNG. The kit has no channel variants and forbids recolouring, so all three
  channels carry the same art under upstream's internal file names (`black-*`, `blueprint-*`,
  `nightly-*`), which an upstream merge expects.
- `assets/prod/logo.svg`: the kit's dark lockup. Nothing in the app reads it.
- The browser icons in `apps/web/public`: the same bytes `scripts/apply-web-brand-assets.ts`
  copies from the development web set.
- The same favicons and Apple touch icon in `apps/marketing/public`.
- The Android artwork in `apps/mobile/assets`.

Run `node bd/brand/generate.mjs` to rewrite them, `--check` to verify without writing (it names
every file whose bytes differ; `scripts/check-fork-invariants.sh` runs it before every push), and
`--table` to list every output with its pixels, kit file and how it was made. Where the kit has no
file at a size the build needs, the generator resamples with `sharp` and Lanczos3 and says so.

## macOS icons: a stand-in, and what is still owed

`*-macos-1024.png` is a stand-in made on Linux, not an Icon Composer export: `sharp` scales the
kit's `app-icon-1024.png` to 824 with Lanczos3 and centres it on a transparent 1024 canvas, which
gives the classic macOS safe area (an opaque 824 × 824 body inset 100 pixels on every side) but
none of Icon Composer's native shadow.

The real exports need a Mac. Redraw each Icon Composer project from the kit's `app-icon-1024.png`,
open it in Icon Composer and export with exactly these settings:

- Platform: `macOS pre-Tahoe`
- Appearance: `Default`
- Size: `1024pt`
- Scale: `1×`

Save the three exports to:

- `dev/app-icon.icon` -> `dev/blueprint-macos-1024.png`
- `nightly/app-icon.icon` -> `nightly/nightly-macos-1024.png`
- `prod/app-icon.icon` -> `prod/black-macos-1024.png`

Do not resize, composite, or otherwise post-process the exported PNGs. Until the projects are
redrawn, the iOS builds ship upstream's icon.

`vp run icons:export` and `vp run icons:check` (`scripts/export-brand-icons.ts`) still read the
Icon Composer projects. Do not run the export before they are redrawn: it would overwrite the
kit's files with upstream's art. Even afterwards, `icons:check` compares bytes with Icon Composer's own
re-encoding of the art, so it cannot vouch for the files the generator writes;
`node bd/brand/generate.mjs --check` does. `icons:check` is for the `.icon` projects themselves.

## Android launcher and splash artwork

Android masks the central two thirds of both canvases: 72dp of the 108dp adaptive icon and 192dp
of the Android 12+ splash. The generator keeps the art inside that zone, so the mask never cuts an
ear:

- `android-icon-foreground.png` and `android-icon-mark.png`: the transparent mark, scaled into
  the inner two thirds of a 432 canvas. The mark's ring spans that square, so a round mask can
  trim its leftmost and rightmost points.
- `android-icon-background-dev.png` and `-nightly.png`: solid panels in the kit's panel colour,
  `#171C26`, which is also `androidAdaptiveBackgroundColor` in `apps/mobile/app.config.ts`.
- `android-splash-icon-*.png`: the app icon, scaled into the inner two thirds of a 1152 panel.
- `android-notification-icon.png`: the mono mark as white, its starlight coverage over night slate
  as the alpha.
- `android-icon-legacy.png`: the app icon as it is.

`scripts/export-android-icons.ts` renders upstream's layers; do not run it.
