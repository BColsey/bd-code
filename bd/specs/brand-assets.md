# Brand assets

Implementation guide: section 3.3 (icons and wordmarks) and `TRADEMARK.md`. BD Code must not
ship T3's or M3's marks. The owner is making the art. This says what the build needs, so it can be
handed over once and wired in without guesswork.

## What to hand over

Two SVG files are enough. Everything else in this repository is generated from them or is a copy.

1. **The mark**: the app icon artwork as a square SVG with a 1024 × 1024 viewBox, drawn edge to
   edge. Each system masks it, so nothing important may sit in the outer tenth. If the background
   and the mark are separate layers, hand over `background.svg` and `mark.svg`: that is what the
   icon projects and the Android exporter read.
2. **The wordmark**: one SVG, one colour, filled with `currentColor`, about 1.7 times as wide as
   it is tall, legible at 10 pixels tall. It replaces the "M3" glyph in the sidebar, on the
   standalone pages and in two places on mobile.

Optional: a different background colour for development and nightly builds, so that a
development build is recognisable next to a release.

## Where it lands

| Asset                                    | Made from                    | By                                                              | Needs                        |
| ---------------------------------------- | ---------------------------- | --------------------------------------------------------------- | ---------------------------- |
| Web favicon, 192, 512 and the touch icon | mark                         | `scripts/apply-web-brand-assets.ts`                             | Linux                        |
| Windows `.ico` and the Linux icon        | mark                         | `scripts/export-brand-icons.ts`                                 | Linux                        |
| Android adaptive, splash, notification   | mark and background          | `scripts/export-android-icons.ts`                               | Linux                        |
| iOS `.icon` bundles in `assets/*/`       | `background.svg`, `mark.svg` | Icon Composer 2                                                 | macOS; mobile is milestone 7 |
| macOS 1024 icon                          | same                         | Icon Composer, "macOS pre-Tahoe", 1024 pt, 1×                   | macOS                        |
| Wordmark                                 | the wordmark SVG             | by hand, in `M3Wordmark.tsx` under `apps/web` and `apps/mobile` | Linux                        |

`assets/README.md` describes the pipeline and the macOS export settings.

## Rules

- The images under `assets/`, `apps/web/public/` and `apps/mobile/assets/` are outputs. Change
  the source and regenerate, so that `vp run icons:check` can tell when they are stale.
- The sidebar's wordmark carries `aria-label="M3"` in
  `apps/web/src/components/sidebar/SidebarChrome.tsx`. It says "BD" afterwards.
- Two small marks still name another product: the URL and UUID in
  `apps/desktop/gnome-extension/metadata.json`, and the art of the DMG backgrounds in
  `apps/desktop/resources/dmg/` (their text already says BD Code).
- Until the new art is in, the repository is fit for private use only.

## Checks

- `vp run icons:check` passes where it can run. The macOS-only exports are reported as not run.
- No image under `assets/`, `apps/web/public/` or `apps/mobile/assets/` still shows another
  product's mark. This is checked by looking at each image; no script can tell.
- In the running app: the sidebar, a standalone page and the browser tab show the new wordmark.
