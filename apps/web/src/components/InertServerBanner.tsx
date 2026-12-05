import { useAtomValue } from "@effect/atom-react";
import { ShieldAlertIcon } from "lucide-react";
import { Alert, AlertDescription } from "./ui/alert";
import { primaryServerWelcomeAtom } from "../state/server";

/**
 * Shown while the connected server runs in BD Code's inert mode (bd/specs/rehearsal-isolation.md):
 * the server sends the text in its welcome event, so it says the same thing on every client.
 */
export function InertServerBanner() {
  const welcome = useAtomValue(primaryServerWelcomeAtom);
  const notice = welcome?.inert;
  if (notice === undefined || notice === "") return null;
  return (
    <Alert variant="warning" className="rounded-none border-x-0 border-t-0">
      <ShieldAlertIcon />
      <AlertDescription className="whitespace-pre-wrap">{notice}</AlertDescription>
    </Alert>
  );
}
