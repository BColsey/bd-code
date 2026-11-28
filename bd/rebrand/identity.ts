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

  /** Open decision 1: repository owner and name. Until it publishes releases, downloads fail. */
  releasesRepository: "BColsey/bd-code",

  gitIdentity: {
    name: "BD Code",
    email: "bdcode@users.noreply.github.com",
  },
} as const;
