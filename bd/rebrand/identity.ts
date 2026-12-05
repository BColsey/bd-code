/**
 * BD Code's identity: the product name, app id, CLI name, data folder and link schemes.
 *
 * `rebrand.ts` writes these values into upstream's files. To change one, change it here and run
 * `node bd/rebrand/rebrand.ts` again. Values still waiting for an owner's confirmation are marked
 * with the open decision they answer in the implementation guide, section 13.
 */
export const BD_IDENTITY = {
  productName: "BD Code",

  /** Open decision 3. Reverse-DNS under a name the repository owner controls. */
  appId: "io.github.bcolsey.bdcode",

  /**
   * Stem of the Linux desktop entries. Electron derives the window class from the desktop file
   * name, so the installed launcher must use the same stem.
   */
  linuxDesktopStem: "io.github.bcolsey.BDCode",

  /** Open decision 2. `bd` is taken by the Beads issue tracker. */
  cliBinary: "bdcode",

  /** Folder under the home directory. Never shared with T3 Code (`~/.t3`). */
  dataDir: ".bdcode",
  homeEnv: "BDCODE_HOME",

  urlScheme: "bdcode",
  devUrlScheme: "bdcode-dev",
  previewUrlScheme: "bdcode-preview",
  mobileSlug: "bd-code",

  /**
   * Decided by the owner on 2026-11-28: the `owner/name` of BD Code's own GitHub repository, which
   * holds its source, its issues and its releases. Nothing in the product names another project's.
   */
  repository: "BColsey/bd-code",
  /** The same repository's releases. Until it publishes releases, downloads fail. */
  releasesRepository: "BColsey/bd-code",

  gitIdentity: {
    name: "BD Code",
    email: "bdcode@users.noreply.github.com",
  },
} as const;

/**
 * Phone build variables (`BDCODE_IOS_APPLE_TEAM_ID`, `BDCODE_ANDROID_GOOGLE_SERVICES_FILE`, the
 * Android signing ones) take the prefix of `homeEnv`. They hold the owner's values and have no
 * default: a build without one fails rather than use another team's or key's.
 */
export const BD_BUILD_ENV_PREFIX: string = BD_IDENTITY.homeEnv.replace(/_HOME$/, "_");
