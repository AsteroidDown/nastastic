import { Button, Callout, SegmentedControl } from "@locus-ui/components";
import { ArrowLeft, CircleCheck, LoaderCircle, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Kind, Media } from "../src/web/types";
import { tvdbSeries } from "../src/web/tvdb";
import { combineResults, matchLibrary, rankResults } from "../src/web/search";
import * as api from "./api";
import { PagedGrid } from "./media";
import "./search.css";

type Props = {
  library: Media[];
  demo: boolean;
  query: string;
  close: () => void;
  open: (media: Media, configure?: boolean) => void;
  requested: Set<string>;
};

const filters = [["all", "All"], ["movie", "Movies"], ["show", "TV Shows"]] as const;

// The search view is keyed by query. Leave library matches and the other
// provider in place even when one lookup is still running or needs a retry.
function useProvider(query: string, kind: Kind, enabled: boolean) {
  const [retry, setRetry] = useState(0);
  const [items, setItems] = useState<Media[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await api.discover(query, controller.signal, kind);
        if (controller.signal.aborted) return;
        setItems(result.items);
        setFailed(result.unavailable.includes(kind));
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }, retry ? 0 : query.length === 1 ? 800 : 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, kind, enabled, retry]);
  return {
    kind, name: kind === "show" ? "TheTVDB" : "TMDB",
    items, failed, loading: enabled && !items && !failed,
    retry() { setFailed(false); setItems(undefined); setRetry(n => n + 1); }
  };
}

export function SearchResults({ library, query, demo, close, ...common }: Props) {
  const [filter, setFilter] = useState<Kind | "all">("all");
  const exact = Boolean(tvdbSeries(query));
  const shows = useProvider(query, "show", !demo);
  const movies = useProvider(query, "movie", !demo && !exact);
  const providers = [shows, movies].filter(p => filter === "all" || p.kind === filter);
  const pending = providers.filter(p => p.loading);
  const failed = providers.filter(p => p.failed);
  const { ready, other } = useMemo(() => demo
    ? { ready: [], other: matchLibrary(library, query) }
    : combineResults(library, query, rankResults(query, shows.items ?? [], movies.items ?? [])),
    [demo, library, query, shows.items, movies.items]);
  const matches = (item: Media) => filter === "all" || item.kind === filter;
  const onPlex = ready.filter(matches);
  const more = other.filter(matches);

  return <section className="search-results">
    <div className="section-heading search-title">
      <Button className="back" aria-label="Back" onClick={close}><ArrowLeft/></Button>
      <h1>Search results</h1>
      {!exact && <SegmentedControl.Root variant="muted" className="filters" aria-label="Media type" value={filter}>
        {filters.map(([key, label]) => <SegmentedControl.Item key={key} value={key} onChange={() => setFilter(key)}>{label}</SegmentedControl.Item>)}
      </SegmentedControl.Root>}
    </div>
    {onPlex.length > 0 && <section>
      <h2><CircleCheck/>On Plex <span>{onPlex.length}</span></h2>
      <PagedGrid key={"plex-" + filter} items={onPlex} {...common}/>
    </section>}
    {more.length > 0 && <section>
      <h2><Plus/>{demo ? "Demo titles" : "More titles"} <span>{more.length}</span></h2>
      <PagedGrid key={"more-" + filter} items={more} {...common}/>
    </section>}
    {pending.length > 0 && <p className="lookup" role="status">
      <LoaderCircle className="loading" size={17}/>Searching {pending.map(p => p.name).join(" and ")}…
    </p>}
    {failed.length > 0 && <Callout.Root variant="muted" className="lookup" severity="warning" announcement="polite">
      {failed.map(p => p.name).join(" and ")} search unavailable.
      <Callout.Action onClick={() => failed.forEach(p => p.retry())}>Retry</Callout.Action>
    </Callout.Root>}
    {!pending.length && !failed.length && !onPlex.length && !more.length && <div className="empty">
      <Search size={32}/><h2>No matches</h2>
      {filter !== "all" ? <Button variant="outlined" className="secondary" onClick={() => setFilter("all")}>Show all types</Button>
        : "Try a different title or an exact TVDB ID."}
    </div>}
  </section>;
}
