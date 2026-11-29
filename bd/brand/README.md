<p align="center">
  <img src="social/social-card.png" width="640" alt="bd code, a tool by nebnet">
</p>

BD Code's name, logo, colours and the rules for using them. Read this before you change how the app looks, add a screen, or put the name on something new.

- [The idea](#the-idea)
- [Name](#name)
- [Logo](#logo)
- [The living logo](#the-living-logo)
- [Colour](#colour)
- [Type](#type)
- [The Nebnet family](#the-nebnet-family)
- [T3 Code](#t3-code)
- [What's in this folder](#whats-in-this-folder)

## The idea

The mark is a grey tabby cat, drawn as a cloud of points in space. It is taken from one real cat (`reference/cat.jpg`): grey fur, heavy-lidded yellow-green eyes, a white chin and a pink nose. The eyes are the one bright thing, and they glow.

## Name

- **BD Code**, two words, capital B, D and C, in text.
- **bd code**, all lowercase, in the wordmark only.
- BD Code is a tool by Nebnet. Where there is room, the lockup says so: "bd code, a tool by nebnet".

## Logo

The logo is a living cloud of about 9,000 points: the cat's head, densest along its outline, with a tilted ring of points orbiting it and a few stray points drifting through. Use it on dark backgrounds only. On a light background, put the mark inside its app icon square.

| File | What it is | Use it for |
|---|---|---|
| `logo/bd-code-logo.js` | The living logo as code. No dependencies. | Anywhere the logo can move: the app's splash, about screen, website hero. |
| `logo/living-logo.html` | A page that shows the living logo. | Seeing it move, and copying the setup. |
| `logo/png/app-icon-*.png` | The cat on a `#171C26` square, full bleed, from 16 to 1024 px. | App stores and launchers. They round the corners themselves. |
| `logo/png/app-icon-rounded-512.png` | The same with rounded corners. | Web pages, avatars. |
| `logo/png/favicon.ico` | 16, 32 and 48 px. | Browser tabs. |
| `logo/png/mark-*.png` | The cat with its orbit ring, on night slate, 512 to 2048 px. | Anywhere a still logo is needed. |
| `logo/png/mark-transparent-1024.png` | The same on a transparent background. | Dark backgrounds only. The points are lit, so they wash out on light ones. |
| `logo/png/mark-mono-1024.png` | Starlight points only. | Where only one colour is possible. |
| `logo/video/living-logo-720.mp4`, `living-logo-320.gif` | 12 seconds of the living logo, which covers one breath, one blink and both ear flicks. | Previews, READMEs, slides. |
| `wordmark/wordmark-light.svg`, `wordmark-dark.svg` | "bd code" drawn as lines, in blanket or night slate. | Headers. Light lettering on dark, dark on light. |
| `wordmark/lockup-light.svg`, `lockup-dark.svg` | The wordmark with "a tool by nebnet". | Footers, about screens, the social card. |
| `social/social-card.png` | 1280 × 640. | GitHub's social preview and link previews. |

The wordmark is drawn as lines, not set in a font, so it looks the same everywhere. The "a tool by" in the lockup is text, set in Figtree, then Inter, then the system font. Every PNG in this folder was rendered from `bd-code-logo.js`, so they all match the living logo.

Rules:

- **Use the files as they are.** Scale the whole mark. Do not crop the ears, recolour single parts, add an outline or a drop shadow, or put it in a frame other than the app icon square.
- **Dark backgrounds.** The points are lit and add up where they overlap. On light backgrounds they disappear.
- **Small sizes.** At 16 and 32 px the points blur into an outline with two eyes. That is accepted.
- **The cat stays this cat.** Grey fur, yellow-green eyes, white chin, pink nose. New artwork starts from the cat or the points, not from other animals or code symbols.

## The living logo

```html
<canvas id="logo" style="width: 320px; height: 320px"></canvas>
<script src="bd-code-logo.js"></script>
<script>BDCodeLogo.mount(document.getElementById('logo'));</script>
```

`mount(canvas, options)` returns `{ stop(), drawAt(seconds) }`. The options are listed at the top of `bd-code-logo.js`. The ones you will use most:

| Option | Default | What it does |
|---|---|---|
| `points` | 9000 | Fewer for small canvases: about 1,200 at 64 px and 500 at 32 px. |
| `span` | 74 | 74 shows the orbit ring. 58 to 60 crops to the head, as the app icon does. |
| `bg`, `radius` | none | Fill a background first. With `radius: 0.22` it is an app icon. |
| `mode` | `'bd'` | `'mono'` for starlight only. |
| `still`, `time` | false, 0 | Draw one frame. `time: 0` is front-facing with the eyes open. |

How it moves:

- **It sways** slowly in 3D and tilts its head.
- **It blinks** every 9 seconds, slowly, the way a cat does when it is at ease.
- **An ear flicks** every 7 seconds, and the other every 11.
- **It breathes.** Every 12 seconds the cloud drifts out and comes back together.
- **The ring turns** and stray points drift.
- **It can stop.** With the device's reduced-motion setting on, it draws one still frame. Keep it that way.

## Colour

All taken from the reference photo. `colour/tokens.css` and `colour/tokens.json` have the same values.

| Name | Hex | Used for | On night slate |
|---|---|---|---|
| Night slate | `#0E1117` | The field behind everything. | |
| Panel | `#171C26` | Panels and the app icon square. | |
| Hairline | `#262E3D` | Borders and dividers. | |
| Fur | `#C9D1DC` | The cloud of the head. Secondary text. | 12.3:1 |
| Blanket | `#F4EFE6` | Main text, edges, muzzle, whiskers. Shared with Nebnet. | 16.5:1 |
| Couch | `#7E97BC` | The orbit ring, links, quiet marks. | 6.3:1 |
| Eyes | `#D6DC5C` | The one accent: the eyes, focus rings, primary actions. | 12.8:1 |
| Nose | `#EAA0AE` | The nose and inner ears only. | 9.1:1 |
| Stripes | `#5C6F8C` | The tabby stripes. | 3.7:1, never text |
| Quiet | `#9AA6B8` | Captions and placeholder text. | 7.7:1 |
| Sweater | `#4B5A35` | A quiet second ground for panels. Not in the logo. | not for text |

Rules:

- **One accent.** The eyes' yellow-green is the only accent. Do not add a second.
- **The eyes' colour is never text on a light background.** It is 1.3:1 on blanket. On light grounds, use night slate.
- **Keep text at 4.5:1 or better** against what is behind it.

## Type

Not chosen yet. Until it is, use the system font for interface text. The wordmark does not depend on a font.

## The Nebnet family

BD Code is a Nebnet product, so its logo is built the same way as Nebnet's and every other Nebnet product's:

- One figure drawn as a cloud of points, densest at its edges. For BD Code, the cat.
- A glowing core inside the figure. For BD Code, the eyes.
- An orbit of points around it, and stray points drifting through.
- The name in lowercase, drawn as round-ended lines.
- A near-black field, with points lit so that overlaps glow.

What changes from product to product is the figure and the palette. Do not change the construction.

## T3 Code

BD Code is built on T3 Code, an open-source project under the MIT licence.

- Keep T3 Code's licence and copyright notice with the source, as the MIT licence requires.
- Do not use T3's name, logo or colours in BD Code's logo or branding. Saying in words that BD Code is built on T3 Code is fine.

## What's in this folder

| What | Where |
|---|---|
| This guide | `README.md` |
| Living logo code and demo | `logo/bd-code-logo.js`, `logo/living-logo.html` |
| Still logos, app icons, favicon | `logo/png/` |
| Motion previews | `logo/video/` |
| Wordmarks and lockups (SVG and PNG) | `wordmark/` |
| Social card and the page that made it | `social/` |
| Colour tokens | `colour/` |
| The cat the logo is drawn from | `reference/cat.jpg` |
| Not kept in this copy: the motion previews and the reference photo (`logo/video/`, `reference/`) | Left out: the previews are 10 MB the build does not use, and the photograph is what the logo was drawn from, not a source for it |
