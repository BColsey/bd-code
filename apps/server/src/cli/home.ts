import { BD_IDENTITY } from "@bdcode/kit/rebrand/identity";
import * as Config from "effect/Config";
import * as Option from "effect/Option";

const nonEmpty = Config.map(Option.filter((value: string) => value.trim().length > 0));

/** The home a command uses without `--base-dir`: `BDCODE_HOME`, else the older `BDCODE_HOME`. */
export const configuredHome = Config.all({
  bdcode: Config.String(BD_IDENTITY.homeEnv).pipe(Config.option, nonEmpty),
  t3: Config.String("BDCODE_HOME").pipe(Config.option, nonEmpty),
}).pipe(Config.map(({ bdcode, t3 }) => Option.firstSomeOf([bdcode, t3])));
