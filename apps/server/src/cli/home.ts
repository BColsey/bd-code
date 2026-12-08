import { BD_IDENTITY } from "@bdcode/kit/rebrand/identity";
import * as Config from "effect/Config";
import * as Option from "effect/Option";

/** The home a command uses without `--base-dir`. */
export const configuredHome = Config.String(BD_IDENTITY.homeEnv).pipe(
  Config.option,
  Config.map(Option.filter((value: string) => value.trim().length > 0)),
);
