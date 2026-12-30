import { Button, Callout, Select } from "@locus-ui/components";
import { ArrowUpDown, Search, SlidersHorizontal } from "lucide-react";
import { episodeDates } from "./api";
import type { EpisodeDates, Media } from "../src/web/types";
import { useEffect, useState, useMemo, type ComponentProps } from "react";
import { PagedGrid } from "./media";
import "./collection.css";

const sorts = ["Title A–Z", "Title Z–A", "Newest release", "Oldest release", "Highest rated"];
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export type CollectionOptions = {
  sort: string;
  genre: string;
  year: string;
  rating: string;
  expanded: boolean;
};
const empty = { sort: "", genre: "", year: "", rating: "", expanded: false };

type Props = ComponentProps<typeof PagedGrid> & {
  heading: string;
  defaultSort: string;
  options?: CollectionOptions;
  update: (options: CollectionOptions) => void;
};

function Picker({ label, fallback, value, choices, change, sort = false }: {
  label: string;
  fallback: string;
  value: string;
  choices: string[];
  change: (value: string) => void;
  sort?: boolean;
}) {
  // Locus requires a nonempty item value, including for the reset option.
  const reset = "__default__";
  return <div className={sort ? "collection-picker order-picker" : "collection-picker"}>
    {sort && <ArrowUpDown aria-hidden="true" size={16}/>}
    <Select.Root variant="outlined" value={value || reset}
      onValueChange={next => change(next === reset ? "" : next)}>
      <Select.Trigger aria-label={label}/>
      <Select.Content className="collection-menu" offset="6" align="start">
        <Select.Item value={reset}>{fallback}</Select.Item>
        {choices.map(option => <Select.Item key={option} value={option}>{option}</Select.Item>)}
      </Select.Content>
    </Select.Root>
  </div>;
}

export function Collection({ heading, items, options = empty, update, defaultSort, ...grid }: Props) {
  const { sort, genre, year, rating, expanded } = options;
  const byDate = sort === "Newest release" || sort === "Oldest release";
  const needsDates = byDate && items.some(item=>item.kind==="show" && item.plexKey);
  const [dates,setDates] = useState<EpisodeDates>();
  const [failed,setFailed] = useState(false);
  useEffect(()=>{
    if (!needsDates || dates || failed) return;
    let active = true;
    episodeDates().then(data=>{if(active) setDates(data);},()=>{if(active) setFailed(true);});
    return ()=>{active=false;};
  },[needsDates,dates,failed]);
  const count = [genre, year, rating].filter(Boolean).length;
  const genres = useMemo(() => [...new Set(items.flatMap(item => item.genres ?? []))]
    .sort(collator.compare), [items]);
  const years = useMemo(() => [...new Set(items.map(item => item.year).filter(Boolean))]
    .sort((a,b) => b-a), [items]);
  const results = useMemo(() => {
    const matches = items.filter(item =>
      (!genre || item.genres?.includes(genre)) &&
      (!year || item.year === Number(year)) &&
      (!rating || (item.rating ?? 0) >= Number(rating))
    );
    const newest = sort === "Newest release";
    function release(item:Media) {
      if (item.kind==="show" && item.plexKey) {
        return dates?.[item.plexKey]?.[newest ? "latest" : "earliest"];
      }
      return item.releaseDate ?? (!item.plexKey && item.year ? String(item.year) : undefined);
    }
    if (sort) matches.sort((a,b) => {
      const title = collator.compare(a.title, b.title);
      switch (sort) {
        case "Title Z–A": return -title;
        case "Newest release":
        case "Oldest release": {
          const left = release(a), right = release(b);
          if (left === right) return left ? title : 0;
          if (!left || !right) return left ? -1 : 1;
          return (left < right ? -1 : 1) * (newest ? -1 : 1);
        }
        case "Highest rated": return (b.rating ?? 0) - (a.rating ?? 0) || title;
        default: return title;
      }
    });
    return matches;
  }, [items, sort, genre, year, rating, dates]);
  function reset() { update({...empty, sort, expanded}); }
  return <section className="collection">
    <div className="section-heading">
      <h1>{heading}</h1>
      <span aria-live="polite">{results.length}{count > 0 && " of " + items.length}</span>
      {!!items.length && <div className="collection-tools">
        <Picker label="Sort by" fallback={defaultSort} value={sort} choices={sorts} sort
          change={sort => update({...options, sort})}/>
        <Button variant="outlined" className="secondary filter-toggle" data-active={!!count} aria-expanded={expanded} aria-controls="collection-filters"
          onClick={()=>update({...options,expanded:!expanded})}>
          <SlidersHorizontal/>Filters{count ? " ("+count+")" : ""}
        </Button>
      </div>}
    </div>
    <div id="collection-filters" hidden={!expanded}>
      <Picker label="Genre" fallback="All genres" value={genre} choices={genres}
        change={genre => update({...options, genre})}/>
      <Picker label="Release year" fallback="All years" value={year} choices={years.map(String)}
        change={year => update({...options, year})}/>
      <Picker label="Minimum rating" fallback="All ratings" value={rating && rating + "+ stars"}
        choices={["9+ stars","8+ stars","7+ stars","6+ stars","5+ stars"]}
        change={next => update({...options, rating: next.slice(0,1)})}/>
      <Button variant="outlined" className="secondary" disabled={!count} onClick={reset}>Clear filters</Button>
    </div>
    {needsDates && !dates ? (failed ?
      <Callout.Root variant="muted" severity="error" announcement="urgent">
        Couldn’t load episode dates from Plex.
        <Callout.Action onClick={()=>setFailed(false)}>Try again</Callout.Action>
      </Callout.Root> : <div className="empty" role="status">Loading episode dates from Plex…</div>) : results.length ? <PagedGrid key={JSON.stringify([sort,genre,year,rating])} items={results} {...grid}/>
      : <div className="empty"><Search size={32}/>
        <h2>{count ? "No titles match these filters" : "No titles yet"}</h2>
        {count ? <Button variant="solid" className="primary" onClick={reset}>Show all titles</Button>
          : "Search by name or TVDB ID (e.g. tvdb:371980)."}
      </div>}
  </section>;
}
