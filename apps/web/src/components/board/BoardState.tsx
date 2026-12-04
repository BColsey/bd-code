import { T, useGT } from "gt-react";
import { LockIcon, MessageSquareTextIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { RefreshIcon } from "../ui/refresh-icon";
import { Skeleton } from "../ui/skeleton";

function BoardIcon({ className }: { readonly className?: string }) {
  return <MessageSquareTextIcon aria-hidden className={className} />;
}

export function BoardLoading({ rows = 4 }: { readonly rows?: number }) {
  const gt = useGT();
  return (
    <div className="flex flex-col gap-2" role="status" aria-label={gt("Loading the board")}>
      <Skeleton className="h-3 w-24" />
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} shape="card" className="h-16 w-full" />
      ))}
    </div>
  );
}

export function BoardEmpty({
  icon = "board",
  title,
  description,
  children,
}: {
  readonly icon?: "board" | "locked";
  readonly title: string;
  readonly description: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          {icon === "locked" ? <LockIcon aria-hidden /> : <BoardIcon />}
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {children}
    </Empty>
  );
}

export function BoardError({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  return (
    <BoardEmpty title={gt("Could not load the board")} description={<p>{message}</p>}>
      <Button size="sm" variant="outline" onClick={onRetry}>
        <RefreshIcon size="sm" />
        <T>Retry</T>
      </Button>
    </BoardEmpty>
  );
}

/** The session on this connection lacks the scope every board read needs. */
export function BoardNoAccess({ scope }: { readonly scope: string }) {
  const gt = useGT();
  return (
    <BoardEmpty
      icon="locked"
      title={gt("No access to the board")}
      description={
        <>
          <p>{gt("This connection needs {scope} to read the board.", { scope })}</p>
          <p>
            <T>Someone with full access can grant it under Settings → Sharing &amp; access.</T>
          </p>
        </>
      }
    />
  );
}
