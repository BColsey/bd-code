import { T } from "gt-react";

import { cn } from "~/lib/utils";

import { CommandBlock } from "./CommandBlock";

/**
 * Setup steps for another computer: install BD Code there, then run `command`. BD Code has no
 * hosted installer and publishes no npm package (bd/adr/0009), so the step names its release.
 */
export function InstallT3Commands({
  command,
  className,
}: {
  readonly command: string;
  readonly className?: string;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      <p className="text-xs text-muted-foreground">
        <T>
          Install BD Code on that computer first: download the release for its platform from{" "}
          <a href="https://github.com/BColsey/bd-code/releases" target="_blank" rel="noreferrer">
            GitHub Releases
          </a>
          , unpack the archive and run <code className="font-mono">scripts/install.sh</code>{" "}
          (Windows: <code className="font-mono">scripts/install.ps1</code>) from it. BD Code has no
          hosted installer and is not on npm.
        </T>
      </p>
      <p className="text-xs text-muted-foreground">
        <T>Then</T>
      </p>
      <CommandBlock command={command} />
    </div>
  );
}
