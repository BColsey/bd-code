# Brand assets

Implementation guide: section 3.3 (icons and wordmarks) and `TRADEMARK.md`. BD Code must not
ship upstream's marks. The owner's brand kit has arrived; this says where it lives, how it
reaches the build, and what is still owed.

## The kit

`bd/brand/` is the owner's kit, copied as it is; its `README.md` carries the rules (use the files
as they are, scale the whole mark, never crop or recolour, dark backgrounds only, the eyes'
yellow-green is the one accent). It was expected as SVG sources. It is PNGs rendered from
`logo/bd-code-logo.js`, plus the wordmark and lockups as SVG, the living logo as code, and the
colour tokens. The build takes:

- `logo/png/app-icon-{16,32,48,64,128,180,192,256,512,1024}.png`: the cat on the `#171C26`
  square, full bleed. App icons, favicons and the Windows `.ico`.
- `logo/png/favicon.ico`: 16, 32 and 48 px, copied as it is.
- `logo/png/mark-transparent-1024.png`: the cat and its orbit ring on transparency. Android's
  adaptive layers.
- `logo/png/mark-mono-1024.png`: starlight on night slate. The notification icon's mask.
- `wordmark/lockup-dark.svg`: `assets/prod/logo.svg`, which nothing reads.

The kit has no channel variants and forbids recolouring, so dev, nightly and prod carry the same
art. Left out of the copy: `logo/video/` (previews the build does not use) and `reference/` (the
photograph the logo was drawn from).

## Where it lands

| Asset                                                                 | Made from                         | By                                                                                 | Needs                              |
| --------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------- |
| Per channel: web favicon set, iOS and Linux 1024 PNGs, Windows `.ico` | `app-icon-*.png`, `favicon.ico`   | `bd/brand/generate.mjs`                                                            | Linux                              |
| macOS 1024 PNG (a stand-in: 824 centred on a transparent 1024)        | `app-icon-1024.png`               | `bd/brand/generate.mjs`                                                            | Linux; the real export needs a Mac |
| `apps/web/public` icons                                               | the development web set           | `bd/brand/generate.mjs`; `scripts/apply-web-brand-assets.ts` copies the same bytes | Linux                              |
| Android adaptive, splash, notification, legacy                        | the three marks, the panel colour | `bd/brand/generate.mjs`                                                            | Linux                              |
| iOS `.icon` projects in `assets/*/` and the macOS export              | the kit's art                     | Icon Composer 2                                                                    | macOS: **still owed**              |
| Wordmark in the UI                                                    | `wordmark/*.svg`                  | by hand, in `M3Wordmark.tsx` under `apps/web` and `apps/mobile`                    | Linux                              |

`assets/README.md` describes the generator, the macOS export settings and the Android geometry.
`bd/brand/generate.mjs --check` recomputes every output in memory and fails naming any file whose
bytes differ; `scripts/check-fork-invariants.sh` runs it, so an upstream merge cannot quietly
bring the old art back.

## Still owed: a Mac

1. The three Icon Composer projects, `assets/{prod,dev,nightly}/app-icon.icon`, still hold upstream's
   `text.svg` and `background.svg`. They cannot be authored on Linux. Redraw them from the kit's
   `app-icon-1024.png`, export the macOS PNGs with the settings in `assets/README.md`, and only
   then distribute a macOS or iOS build: an iOS build takes its App Store icon from the projects,
   so until then it ships upstream's.
2. `vp run icons:check` needs Icon Composer and compares the projects' exports with the tracked
   files. It cannot run on Linux and says nothing about the files the generator writes.

## Rules

- The images under `assets/`, `apps/web/public/` and `apps/mobile/assets/` are outputs. Change
  the kit and run `node bd/brand/generate.mjs`; never edit an image by hand.
- The sidebar's wordmark is named "bd code" for screen readers, as the kit's wordmark reads
  (`apps/web/src/components/sidebar/SidebarChrome.tsx`).
- Two small marks still name another product: the URL and UUID in
  `apps/desktop/gnome-extension/metadata.json`, and the art of the DMG backgrounds in
  `apps/desktop/resources/dmg/` (their text already says BD Code).
- Until the Icon Composer projects are redrawn, the repository is fit for private use only.

## Checks

- `node bd/brand/generate.mjs --check` exits 0 on Linux; `scripts/check-fork-invariants.sh` runs it.
- `vp run icons:check` passes on a Mac once the projects are redrawn. Until then it is not run.
- No image under `assets/`, `apps/web/public/` or `apps/mobile/assets/` still shows another
  product's mark. The three `.icon` projects do, until redrawn. This is checked by looking at each
  image; no script can tell.
- In the running app: the sidebar, a standalone page and the browser tab show the new wordmark.
