import { Skeleton, Tooltip } from "@locus-ui/components";
import { createPortal } from "react-dom";
import { useCallback, useState, type ReactElement, type ReactNode } from "react";

export function Hint({ label, children }: { label: string; children: ReactElement }) {
  return <Tooltip.Root side="top" openOnFocus>
    <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
    <Tooltip.Content variant="solid">{label}</Tooltip.Content>
  </Tooltip.Root>;
}

export function Loading({ library = false }: { library?: boolean }) {
  return <div role="status">
    <span className="sr-only">{library ? "Loading titles" : "Loading details"}</span>
    {library ? <div className="grid" aria-hidden="true">
      {Array.from({ length: 12 }, (_, i) => <Skeleton key={i} className="poster" variant="shimmer" />)}
    </div> : <Skeleton className="title-placeholder" variant="shimmer" aria-hidden="true" />}
  </div>;
}

// Locus only accepts Header and Content inside an Item. Keep these controls
// outside both the toggle button and the collapsed (inert) episode list.
export function SeasonActions({ children }: { children: ReactNode }) {
  const [item, setItem] = useState<Element | null>(null);
  const locateItem = useCallback((node: HTMLSpanElement | null) => {
    if (node) setItem(node.closest(".accordion-item"));
  }, []);
  return <>
    <span hidden ref={locateItem} />
    {item && createPortal(children, item)}
  </>;
}
