import Constants from "expo-constants";

/** The scheme this build answers links on, from app.config.ts; none when the config names none. */
export function appScheme(): string | undefined {
  const scheme = Constants.expoConfig?.scheme;
  return (Array.isArray(scheme) ? scheme[0] : scheme) || undefined;
}

/** This build's own link prefix, such as `bdcode://`, for a link that must open this build. */
export function appLinkPrefix(): string | undefined {
  const scheme = appScheme();
  return scheme ? `${scheme}://` : undefined;
}
