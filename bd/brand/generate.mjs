// Rewrites every icon the build takes from the kit in bd/brand, whose README binds it: whole
// images are scaled with Lanczos3, never cropped, recoloured or framed. `--check` recomputes each
// file in memory and exits 1 naming the ones whose bytes differ; `--table` lists the outputs.

// Plain JavaScript, like bd/egress-test/hook.mjs: the language service that checks this package's
// TypeScript rejects `node:` imports, and reading and writing the files needs them.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import sharp from "sharp";

const repositoryRoot = NodePath.resolve(import.meta.dirname, "..", "..");
const kitPath = (...parts) => NodePath.join(repositoryRoot, "bd", "brand", ...parts);
const kitPngPath = (name) => kitPath("logo", "png", name);
const KIT_PNG = "bd/brand/logo/png";

const tokens = JSON.parse(NodeFS.readFileSync(kitPath("colour", "tokens.json"), "utf8"));
const rgb = (hex) => [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
const PANEL = tokens.panel.value;
const BLANKET = rgb(tokens.blanket.value);
const NIGHT_SLATE = rgb(tokens["night-slate"].value);
const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };
const KERNEL = sharp.kernel.lanczos3;

/** The kit's PNG at its named size, or an error: a changed kit must be looked at, not resampled. */
const kitPng = (name, size) => {
  const contents = NodeFS.readFileSync(kitPngPath(name));
  if (contents.readUInt32BE(16) !== size || contents.readUInt32BE(20) !== size) {
    throw new Error(`${name} is not ${size}x${size}: the kit changed, so this generator must too.`);
  }
  return contents;
};

const resized = (contents, size) =>
  sharp(contents).resize(size, size, { kernel: KERNEL }).png().toBuffer();

const centredOn = (input, size, canvas, background) =>
  sharp({ create: { width: canvas, height: canvas, channels: 4, background } })
    .composite([{ input, left: (canvas - size) / 2, top: (canvas - size) / 2 }])
    .png()
    .toBuffer();

const solidPanel = (size) =>
  sharp({ create: { width: size, height: size, channels: 4, background: PANEL } })
    .png()
    .toBuffer();

const WINDOWS_ICON_SIZES = [16, 24, 32, 48, 64, 128, 256];

const pngIco = (renditions) => {
  const directory = Buffer.alloc(6 + 16 * renditions.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(renditions.length, 4);
  let offset = directory.length;
  renditions.forEach(({ size, contents }, index) => {
    const entry = 6 + 16 * index;
    directory.writeUInt8(size === 256 ? 0 : size, entry);
    directory.writeUInt8(size === 256 ? 0 : size, entry + 1);
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(contents.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += contents.length;
  });
  return Buffer.concat([directory, ...renditions.map(({ contents }) => contents)]);
};

const icoSizes = (contents) =>
  Array.from({ length: contents.readUInt16LE(4) }, (_, index) => {
    const entry = 6 + 16 * index;
    return contents.readUInt8(entry) || 256;
  });

// The kit has no 24 px icon, so that rendition is its 32 px one reduced.
const windowsIcon = async () =>
  pngIco(
    await Promise.all(
      WINDOWS_ICON_SIZES.map(async (size) => ({
        size,
        contents:
          size === 24
            ? await resized(kitPng("app-icon-32.png", 32), 24)
            : kitPng(`app-icon-${size}.png`, size),
      })),
    ),
  );

// Upstream's file names, except the production icons, which ship and so lose upstream's prefix
// (bd/rebrand/names.ts renames them after a merge).
const CHANNELS = [
  { directory: "assets/dev", web: "blueprint", app: "blueprint" },
  { directory: "assets/nightly", web: "nightly", app: "nightly" },
  { directory: "assets/prod", web: "black", app: "black", windows: "black" },
];

const copiedFile = (file, source) => ({
  file,
  from: NodePath.relative(repositoryRoot, source),
  how: "copied",
  render: () => NodeFS.readFileSync(source),
});

const copiedPng = (file, name, size) => ({
  file,
  from: `${KIT_PNG}/${name}`,
  how: "copied",
  render: () => kitPng(name, size),
});

const channelOutputs = ({ directory, web, app, windows }) => {
  const at = (name) => `${directory}/${name}`;
  return [
    copiedFile(at(`${web}-web-favicon.ico`), kitPngPath("favicon.ico")),
    copiedPng(at(`${web}-web-favicon-16x16.png`), "app-icon-16.png", 16),
    copiedPng(at(`${web}-web-favicon-32x32.png`), "app-icon-32.png", 32),
    copiedPng(at(`${web}-web-apple-touch-180.png`), "app-icon-180.png", 180),
    copiedPng(at(`${web}-web-icon-192x192.png`), "app-icon-192.png", 192),
    copiedPng(at(`${web}-web-icon-512x512.png`), "app-icon-512.png", 512),
    copiedPng(at(`${app}-ios-1024.png`), "app-icon-1024.png", 1024),
    copiedPng(at(`${app}-universal-1024.png`), "app-icon-1024.png", 1024),
    {
      file: at(`${windows ?? app}-windows.ico`),
      from: `${KIT_PNG}/app-icon-{16,24,32,48,64,128,256}.png`,
      how: `PNG renditions in a .ico; the 24 px one is app-icon-32.png at 24 (lanczos3)`,
      render: windowsIcon,
    },
    {
      file: at(`${app}-macos-1024.png`),
      from: `${KIT_PNG}/app-icon-1024.png`,
      how: "824 (lanczos3) centred on a transparent 1024 canvas: the classic macOS safe area, a Linux stand-in",
      render: async () =>
        centredOn(await resized(kitPng("app-icon-1024.png", 1024), 824), 824, 1024, TRANSPARENT),
    },
  ];
};

// scripts/lib/brand-assets.ts copies the development web set to these names, so the browser tab
// shows the same bytes the desktop build does.
const WEB_PUBLIC = [
  ["favicon.ico", "blueprint-web-favicon.ico"],
  ["favicon-16x16.png", "blueprint-web-favicon-16x16.png"],
  ["favicon-32x32.png", "blueprint-web-favicon-32x32.png"],
  ["apple-touch-icon.png", "blueprint-web-apple-touch-180.png"],
  ["icon-192x192.png", "blueprint-web-icon-192x192.png"],
  ["icon-512x512.png", "blueprint-web-icon-512x512.png"],
].flatMap(([name, source]) => {
  const file = NodePath.join(repositoryRoot, "assets", "dev", source);
  const apps = name.startsWith("icon-") ? ["web"] : ["web", "marketing"];
  return apps.map((app) => copiedFile(`apps/${app}/public/${name}`, file));
});

// Android masks the central two thirds of both canvases: 72dp of the 108dp adaptive icon and
// 192dp of the 288dp splash. The art sits in that zone, so the mask never cuts an ear.
const ADAPTIVE_CANVAS = 432;
const ADAPTIVE_SAFE_ZONE = 288;
const SPLASH_CANVAS = 1152;
const SPLASH_SAFE_ZONE = 768;

const markInSafeZone = async () =>
  centredOn(
    await resized(kitPng("mark-transparent-1024.png", 1024), ADAPTIVE_SAFE_ZONE),
    ADAPTIVE_SAFE_ZONE,
    ADAPTIVE_CANVAS,
    TRANSPARENT,
  );

const splashIcon = async () =>
  centredOn(
    await resized(kitPng("app-icon-1024.png", 1024), SPLASH_SAFE_ZONE),
    SPLASH_SAFE_ZONE,
    SPLASH_CANVAS,
    PANEL,
  );

// The mono mark is starlight on night slate, and a notification icon may only be white: each
// pixel's starlight coverage becomes its alpha. Green has the widest range of the three channels.
const notificationIcon = async () => {
  const { data, info } = await sharp(kitPng("mark-mono-1024.png", 1024))
    .raw()
    .toBuffer({ resolveWithObject: true });
  const mask = Buffer.alloc(data.length);
  for (let offset = 0; offset < data.length; offset += 4) {
    const coverage = (data[offset + 1] - NIGHT_SLATE[1]) / (BLANKET[1] - NIGHT_SLATE[1]);
    mask[offset] = 255;
    mask[offset + 1] = 255;
    mask[offset + 2] = 255;
    mask[offset + 3] = Math.round(255 * Math.min(1, Math.max(0, coverage)));
  }
  return sharp(mask, { raw: { width: info.width, height: info.height, channels: 4 } })
    .resize(96, 96, { kernel: KERNEL })
    .png()
    .toBuffer();
};

const ANDROID = "apps/mobile/assets";

const outputs = [
  ...CHANNELS.flatMap(channelOutputs),
  copiedFile("assets/prod/logo.svg", kitPath("wordmark", "lockup-dark.svg")),
  ...WEB_PUBLIC,
  copiedPng(`${ANDROID}/android-icon-legacy.png`, "app-icon-1024.png", 1024),
  ...["dev", "nightly", "prod"].map((variant) => ({
    file: `${ANDROID}/android-splash-icon-${variant}.png`,
    from: `${KIT_PNG}/app-icon-1024.png`,
    how: `${SPLASH_SAFE_ZONE} (lanczos3) centred on a ${PANEL} ${SPLASH_CANVAS} canvas`,
    render: splashIcon,
  })),
  ...["android-icon-foreground.png", "android-icon-mark.png"].map((name) => ({
    file: `${ANDROID}/${name}`,
    from: `${KIT_PNG}/mark-transparent-1024.png`,
    how: `${ADAPTIVE_SAFE_ZONE} (lanczos3) centred on a transparent ${ADAPTIVE_CANVAS} canvas`,
    render: markInSafeZone,
  })),
  {
    file: `${ANDROID}/android-notification-icon.png`,
    from: `${KIT_PNG}/mark-mono-1024.png`,
    how: "white, alpha from the starlight coverage, 96 (lanczos3)",
    render: notificationIcon,
  },
  ...["dev", "nightly"].map((variant) => ({
    file: `${ANDROID}/android-icon-background-${variant}.png`,
    from: "bd/brand/colour/tokens.json (panel)",
    how: `solid ${PANEL}`,
    render: () => solidPanel(ADAPTIVE_CANVAS),
  })),
];

const pixels = async (file, contents) =>
  file.endsWith(".ico")
    ? icoSizes(contents).join(", ")
    : await sharp(contents)
        .metadata()
        .then(({ width, height }) => `${width}x${height}`);

const main = async () => {
  if (process.argv.includes("--table")) {
    const rows = [];
    for (const { file, from, how, render } of outputs) {
      rows.push(`| \`${file}\` | ${await pixels(file, await render())} | \`${from}\` | ${how} |`);
    }
    console.log(`| File | Pixels | Kit file | How |\n|---|---|---|---|\n${rows.join("\n")}`);
    return;
  }

  const check = process.argv.includes("--check");
  const stale = [];
  for (const { file, render } of outputs) {
    const contents = await render();
    const target = NodePath.join(repositoryRoot, file);
    if (!check) {
      NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
      NodeFS.writeFileSync(target, contents);
      continue;
    }
    const current = NodeFS.existsSync(target) ? NodeFS.readFileSync(target) : undefined;
    if (current === undefined || !current.equals(contents)) stale.push(file);
  }
  if (!check) {
    console.log(`Wrote ${outputs.length} brand assets from bd/brand.`);
    return;
  }
  if (stale.length > 0) {
    console.error(
      `Brand assets differ from bd/brand; run node bd/brand/generate.mjs:\n${stale.map((file) => `  ${file}`).join("\n")}`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`All ${outputs.length} brand assets match bd/brand.`);
};

main().catch((error) => {
  console.error(`brand generation failed: ${error.message}`);
  process.exitCode = 1;
});
