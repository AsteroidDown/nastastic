import { useEffect, useState } from "react";
import { Accordion, Badge, Button, Checkbox, CheckBoxGroup, Panel, ProgressBar, Callout, Link, SegmentedControl } from "@locus-ui/components";
import { ArrowLeft, ArrowUpRight, Check, CircleCheck, CircleDashed, CircleX, Clock3, ArrowDownToLine, CalendarClock, CircleAlert, Package, Pause, SearchX, Inbox, Plus, Search, Trash2, X } from "lucide-react";
import type { Draft, Media, Session, Job, Selection, TitleInfo } from "../src/web/types";
import { Metadata, Poster, Watch } from "./media";
import { Hint, Loading, SeasonActions } from "./ui";
import * as api from "./api";
import "./drafts.css";

// Sort only the displayed options. The first configured profile remains the default.
const profileOrder = ["720p", "1080p", "2160p", "animation"];
function profileRank(profile: string) {
  const index = profileOrder.indexOf(profile.toLowerCase());
  return index < 0 ? profileOrder.length : index;
}

const states = {
  interrupted: ["Interrupted", CircleAlert],
  searching: ["Searching", Search],
  failed: ["Request failed", CircleX],
  search_failed: ["Search failed", CircleX],
  found: ["Queued", Clock3],
  already_exists: ["Already managed", CircleCheck],
  partial: ["Partially queued", CircleDashed],
  manual_options: ["Needs review", CircleAlert],
  unreleased: ["Awaiting release", CalendarClock],
  not_found: ["No release found", SearchX],
  queued: ["Queued", Clock3],
  downloading: ["Downloading", ArrowDownToLine],
  paused: ["Paused", Pause],
  importing: ["Importing", Package],
  awaiting_plex: ["Awaiting Plex", Clock3],
  import_failed: ["Import failed", CircleX],
  download_failed: ["Download failed", CircleX],
  unavailable: ["Checking status", CircleDashed]
} as const;

function formatSpeed(bytes: number) {
  const units = ["B/s","KiB/s","MiB/s","GiB/s"];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length-1) {
    bytes /= 1024;
    unit++;
  }
  return bytes.toLocaleString(undefined,{maximumFractionDigits:1})+" "+units[unit];
}

function formatEta(seconds?: number) {
  if (!seconds) return "ETA unavailable";
  if (seconds < 60) return "ETA " + seconds + "s";
  const minutes = Math.floor(seconds/60);
  if (minutes < 60) return "ETA " + minutes + "m" + (seconds%60 ? " " + seconds%60 + "s" : "");
  const hours = Math.floor(minutes/60);
  return "ETA " + hours + "h" + (minutes%60 ? " " + minutes%60 + "m" : "");
}

export function active(job: Job) {
  if (job.transfer) return true;
  return ["searching", "found", "already_exists", "unreleased"].includes(job.status);
}

type StatusProps = { job: Job; demo: boolean };

function StatusBadge({ job, demo }: StatusProps) {
  if (job.status === "complete") return null;
  const state = job.transfer?.stage ?? job.status;
  const [label, Icon] = states[state];
  const error = state.endsWith("_failed") || state === "failed" || state === "interrupted";
  return <Badge variant="muted" color={error ? "danger" : "primary"} className="state">
    <Icon size={13} aria-hidden="true"/>
    {demo && state === "found" ? "Simulated" : label}
  </Badge>;
}

function RequestMeta({ job, demo }: StatusProps) {
  const { season, quality, episode, picks } = job.selection;
  return <span>{season && scope(season, episode, picks) + " · "}
    {job.media.kind === "show" && job.media.inLibrary && !demo ? "Existing profile" : quality}
  </span>;
}

function Status({ job, demo, card }: StatusProps & { card?: boolean }) {
  const live = job.transfer;
  const meter = live?.stage === "downloading" || live?.stage === "paused";
  return <div className="status">
    {!card && <><StatusBadge job={job} demo={demo}/><RequestMeta job={job} demo={demo}/></>}
    {job.status === "complete" ? job.completedAt && <p>
      <time dateTime={job.completedAt}>Completed {new Date(job.completedAt).toLocaleDateString(undefined, {dateStyle:"medium"})}</time>
    </p> : meter ? <>
      {live.stage === "downloading" && <p className="transfer-stats">
        {live.message && <span>{live.message}</span>}
        {live.bytesPerSecond !== undefined && <strong>{formatSpeed(live.bytesPerSecond)}</strong>}
        <span>{formatEta(live.etaSeconds)}</span>
      </p>}
      {live.percent !== undefined && <RequestProgress label={job.media.title+" download"} ready={0} total={100} fraction={live.percent}/>}
    </> : <p>{live?.message ?? job.message}</p>}
    {live && job.status === "partial" && <p>{job.message}</p>}
    {job.availability && <>
      <span>{job.availability.ready} of {job.availability.total} requested episodes available</span>
      {!meter && <RequestProgress label={job.media.title} {...job.availability}/>}
    </>}
  </div>;
}

function scope(season?: Selection["season"], episode?:number, picks?:Selection["picks"]) {
  if (picks?.length) return picks.length===1 ? "Season " + picks[0][0] + " · Episode " + picks[0][1]
    : picks.length + " episodes · " + [...new Set(picks.map(([s])=>"S"+s))].join(", ");
  if (episode) return "Season " + season + " · Episode " + episode;
  return season === "full" ? "Full series" : season ? "Season " + season : "Movie";
}

function destination(media: Media) {
  return media.kind === "show" ? "Sonarr" : "Radarr";
}

type HistoryProps = {
  library: ReadonlyMap<string, Media>;
  jobs: Job[];
  drafts: Draft[];
  session: Session;
  discover: () => void;
  open: (media: Media, configure?: boolean, initialSeason?: Selection["season"], initialEpisode?:number, initialPicks?:Selection["picks"]) => void;
  removed: (id: string) => void;
};

function RequestActivity({draft,elapsed}:{draft:Draft;elapsed:number|null}) {
  const {media,season,episode,picks} = draft;
  const [guide,setGuide] = useState<TitleInfo|null>();
  useEffect(()=>{
    if (media.kind!=="show" || !media.plexKey) return;
    let current = true;
    api.title(media.id).then(data=>{if(current) setGuide(data);},()=>{if(current) setGuide(null);});
    return ()=>{current=false;};
  },[media.id,media.kind,media.plexKey]);
  const selected = picks ?? (episode && typeof season==="number" ? [[season,episode] as [number,number]] : undefined);
  if (elapsed!==null) return <RequestPreview label={media.title} picks={selected} elapsed={elapsed} movie={media.kind==="movie"}/>;
  let ready = media.kind==="movie" && media.plexKey ? 1 : 0;
  let total = selected?.length ?? 1;
  if (media.kind==="show" && media.plexKey) {
    if (!guide) return <span>{guide===null?"Couldn’t check Plex":"Checking availability…"}</span>;
    const owned = new Set(guide.episodes.filter(e=>e.url).map(e=>e.season+":"+e.number));
    if (selected) ready = selected.filter(([s,n])=>owned.has(s+":"+n)).length;
    else {
      const rows = guide.episodes.filter(e=>(season==="full" || e.season===season) && (e.url || e.eligible));
      if (guide.incomplete || !rows.length) return <span>Requested</span>;
      ready = rows.filter(e=>e.url).length;
      total = rows.length;
    }
  }
  return <>
    <div className="request-states">
      {ready===total ? <span data-stage="Available"><CircleCheck size={15}/>Available</span>
        : <span data-stage="Requested"><Check size={15}/>Requested</span>}
      {total>1 && <span>{ready} of {total} available</span>}
    </div>
    {total>1 && <RequestProgress label={media.title} ready={ready} total={total}/>}
  </>;
}

function DraftRow({ draft, live, open, removed, elapsed }: Pick<HistoryProps, "open" | "removed"> & {
  draft: Draft; live: boolean; elapsed:number|null;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const { media, season } = draft;
  const review = live && !(media.kind === "movie" && media.plexKey);
  async function remove() {
    setError("");
    setPending(true);
    try {
      await api.removeDraft(draft.id);
      removed(draft.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPending(false);
    }
  }
  return <article className="draft-row">
    <button className="draft-title" onClick={() => open(media, false, season, draft.episode, draft.picks)}>
      <span className="thumb"><Poster media={media}/></span>
      <span>
        <strong>{media.title}</strong> {media.year || ""}
        <span className="draft-meta">{scope(season, draft.episode, draft.picks)} · {destination(media)}</span>

      </span>
    </button>
    <div className="request-activity"><RequestActivity draft={draft} elapsed={elapsed}/></div>
    <div className="draft-actions">
      <Button variant="outlined" className="secondary" onClick={() => open(media, review, season, draft.episode, draft.picks)}>
        {review ? "Review request" : "Details"}
      </Button>
      {elapsed===null && <Hint label="Remove request"><Button className="draft-remove" onClick={remove} disabled={pending}
        aria-label={"Remove request for " + media.title + " · " + scope(season, draft.episode, draft.picks)}>
        <Trash2 size={18}/>
      </Button></Hint>}
    </div>
    {error && <Callout.Root variant="muted" severity="error" announcement="urgent">{error}</Callout.Root>}
  </article>;
}

export function History({ library, jobs, drafts, session, removed, discover, open }: HistoryProps) {
  const demo = session.mode === "demo";
  const drafting = session.mode === "plex";
  const [elapsed,setElapsed] = useState<number|null>(null);
  const live = session.mode === "live";
  const [mine,setMine] = useState(false);
  type Filter = "Active" | "Complete" | "All";
  const [filter,setFilter] = useState<Filter>();
  const scoped = mine ? jobs.filter(job=>job.mine !== false) : jobs;
  const groups = {
    Active: scoped.filter(job=>active(job) || job.status==="partial"),
    Complete: scoped.filter(job=>job.status==="complete"),
    All: scoped
  };
  const selected = live ? filter ?? (groups.Active.length ? "Active" : "All") : "All";
  const visible = groups[selected];
  const showDrafts = drafts.length > 0 && (!live || (mine && selected==="All"));
  const preview = drafting && elapsed!==null && drafts.length>0;
  useEffect(()=>{
    if (!preview) return;
    const timer = window.setInterval(()=>setElapsed(t=>t===null?null:t+1),1000);
    return ()=>window.clearInterval(timer);
  },[preview]);
  return <section className="history">
    <div className="request-heading"><h1>Requests</h1>
      {drafting && drafts.length>0 && <Button variant="outlined" className="secondary" onClick={()=>setElapsed(preview?null:0)}>
        <ArrowDownToLine/>{preview?"Exit preview":"Preview downloads"}
      </Button>}
      {live && <SegmentedControl.Root variant="muted" className="release-filters" aria-label="Request owner" value={mine?"mine":"all"}
        onValueChange={value=>{setMine(value==="mine"); setFilter(undefined);}}>
        <SegmentedControl.Item value="all">All requests</SegmentedControl.Item>
        <SegmentedControl.Item value="mine">My requests</SegmentedControl.Item>
      </SegmentedControl.Root>}
    </div>
    {live ? <div className="history-filters">
      <SegmentedControl.Root variant="muted" className="release-filters" aria-label="Request status" value={selected}>
        {(["Active","Complete","All"] as const).map(label=>
          <SegmentedControl.Item key={label} value={label} count={groups[label].length} onChange={()=>setFilter(label)}>
            {label}
          </SegmentedControl.Item>)}
      </SegmentedControl.Root>
      {!mine && drafts.length>0 && <Button variant="outlined" className="secondary" onClick={()=>{setMine(true);setFilter("All");}}>
        Saved requests ({drafts.length})
      </Button>}
    </div> : <p>{preview ? "Simulated activity · No downloads will start" : demo
      ? "These are simulated requests from this browser." : "Requests are saved locally."}</p>}
    {!visible.length && !showDrafts && <div className="empty">
      <Inbox size={38}/><h2>{selected==="Active" ? "No active requests" : selected==="Complete" ? "No completed requests yet" : "No requests yet"}</h2>
      {scoped.length ? <Button variant="outlined" className="secondary" onClick={()=>setFilter("All")}>Show all statuses</Button>
        : <Button variant="solid" className="primary" onClick={discover}>Discover titles</Button>}
    </div>}
    {showDrafts && <>
      <h2>{preview?"Download preview":"Saved requests"}</h2>
      {drafts.map(draft => <DraftRow elapsed={preview?elapsed:null} key={draft.id} draft={draft} live={live} open={open} removed={removed}/>)}
      {visible.length > 0 && <h2 className="sent-heading">Submitted requests</h2>}
    </>}
    {visible.map(job => {
      const plexUrl = library.get(job.media.id)?.plexUrl;
      return <article key={job.id} className="job">
        <span className="thumb"><Poster media={job.media}/></span>
        <div><button className="job-title" onClick={() => open(job.media, false, job.selection.season, job.selection.episode, job.selection.picks)}>
          <strong>{job.media.title}</strong>
        </button> <span>{job.media.year} · </span><RequestMeta job={job} demo={demo}/>
          {live && <span className="request-by">Requested by {job.mine===false ? job.requester : "you"}{job.source==="discord" && <span className="discord-source"> via Discord</span>}</span>}
          <Status job={job} demo={demo} card/>
        </div>
        <StatusBadge job={job} demo={demo}/>
        {job.status === "complete"
          ? plexUrl && <Watch url={plexUrl}/>
          : <time dateTime={job.createdAt}>Requested {new Date(job.createdAt).toLocaleDateString(undefined, {dateStyle:"medium"})}</time>}
      </article>;
    })}
  </section>;
}

import "./title.css";
import { DownloadPreview, EpisodeStill, SeasonRetry, RequestPreview, RequestProgress } from "./downloads";

function localDay() {
  const now = new Date();
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}

function airDay(airDate?:string) {
  // Compare calendar dates without shifting date-only values across time zones or DST.
  return Date.parse(airDate?.slice(0,10) ?? "");
}

function countdown(day:number, today:number, prefix="Coming") {
  const days = (day - today) / 86400000;
  if (!Number.isFinite(days)) return "Date unknown";
  if (days < 0) return "Check availability";
  if (days === 0) return prefix + " today";
  if (days === 1) return prefix + " tomorrow";
  return prefix + " in " + days + " days";
}

export function Details({ id, seed, configure, session, jobs, close, submitted, history, drafts, saved, initialSeason, initialEpisode, initialPicks }: {
  id:string; seed?: Media; configure?:boolean; initialSeason?: Selection["season"]; initialEpisode?:number; initialPicks?:Selection["picks"];
  drafts: Draft[]; saved: (draft: Draft) => void;
  session: Session; jobs: Job[]; close: () => void;
  submitted: (job: Job) => void; history: () => void;
}) {
  const [preview,setPreview] = useState(()=>session.mode!=="live" &&
    new URLSearchParams(location.search).get("preview")==="downloads");
  useEffect(()=>{
    if (!preview) return;
    const url=new URL(location.href);
    url.searchParams.delete("preview");
    window.history.replaceState(window.history.state,"",url);
  },[preview]);
  const [info,setInfo] = useState<TitleInfo>();
  const [retry,setRetry] = useState(0);
  const [error,setError] = useState("");
  const [pending,setPending] = useState(false);
  const [selected,setSelected] = useState(new Set<string>());
  const [expanded,setExpanded] = useState<string[]>(initialSeason ? [String(initialSeason)] : []);
  const [movie,setMovie] = useState(!!configure);
  const [quality,setQuality] = useState("");
  const media = info?.media ?? seed;
  const show = media?.kind === "show";
  const [today,setToday] = useState(localDay);
  useEffect(()=>{
    if (!show) return;
    const midnight = new Date();
    midnight.setHours(24,0,0,0);
    const timer = window.setTimeout(()=>setToday(localDay()), midnight.getTime()-Date.now());
    return ()=>window.clearTimeout(timer);
  },[today,show]);
  const drafting = session.mode === "plex";
  const demo = session.mode === "demo";
  useEffect(()=>{
    let current = true;
    setError("");
    api.title(id).then(data=>{
      if (!current) return;
      setInfo(data);
      setQuality(session.qualities[data.media.kind][0] ?? "");
      if (configure && initialSeason) setSelected(new Set(data.episodes.filter(e=>e.eligible &&
        (initialPicks ? initialPicks.some(([s,n])=>s===e.season && n===e.number) :
          e.season===initialSeason && (!initialEpisode || initialEpisode===e.number))).map(key)));

    }).catch(err=>{if(current) setError(err.message);});
    return ()=>{current=false;};
  },[id,retry,session]);
  useEffect(()=>{ if(media) document.title = "NAStastic · " + media.title; },[media]);
  const episodes = info?.episodes ?? [];
  const seasons = [...new Set(episodes.map(e=>e.season))].sort((a,b)=>b-a);
  const managed = !show && (media?.plexKey || media?.inLibrary);
  const related = jobs.filter(j=>j.media.id===id);
  const displayed = related.find(job=>job.transfer) ?? related[0];
  const running = related.some(j=>j.status==="searching");
  const prior = [...related.filter(active).map(j=>j.selection), ...(drafting ? drafts.filter(d=>d.media.id===id) : [])];
  type Row = TitleInfo["episodes"][number];
  function key(e:Row) { return e.season + ":" + e.number; }
  function requested(e:Row) {
    return prior.some(p=>p.picks ? p.picks.some(([s,n])=>s===e.season && n===e.number)
      : p.season===e.season && (!p.episode || p.episode===e.number));
  }
  const eligible = episodes.filter(e=>e.eligible && !requested(e));
  const chosen = eligible.filter(e=>selected.has(key(e)));
  const picks: [number,number][] = chosen.map(e=>[e.season,e.number]);
  const reviewing = !preview && info && (show ? chosen.length>0 : movie && !managed && !prior.length);
  function toggle(rows:Row[], checked:boolean) {
    setError("");
    setSelected(prev=>{
      const next = new Set(prev);
      for(const e of rows) checked ? next.add(key(e)) : next.delete(key(e));
      return next;
    });
  }
  function clear() {setSelected(new Set());setMovie(false);setError("");}
  useEffect(()=>{
    if (!reviewing || pending) return;
    function dismiss(event: KeyboardEvent) { if(event.key==="Escape" && !event.defaultPrevented) clear(); }
    window.addEventListener("keydown",dismiss);
    return ()=>window.removeEventListener("keydown",dismiss);
  },[reviewing,pending]);
  async function submit() {
    if (!reviewing || pending || running) return;
    setPending(true);
    setError("");
    try {
      const selection = show ? {id,season:picks[0][0],picks} : {id};
      if (drafting) saved(await api.saveDraft(selection));
      else submitted(await api.request({...selection,quality}));
      clear();
    } catch(err) {setError((err as Error).message);}
    finally {setPending(false);}
  }
  const review = reviewing &&
    <Panel className="selection-sheet" role="region" aria-label="Request selection">
      <div className="selection-count" aria-live="polite">
        <strong>{show ? chosen.length + (chosen.length===1 ? " episode" : " episodes") + " selected" : media?.title}</strong>
        <p>{show ? seasons.filter(s=>chosen.some(e=>e.season===s)).map(s=>"Season "+s+" ("+chosen.filter(e=>e.season===s).length+")").join("  ·  ") : "Movie"}</p>
      </div>
      {!drafting && media && <SegmentedControl.Root className="profiles" aria-label="Quality profile"
        variant="muted" value={quality} onValueChange={setQuality} disabled={pending}>
        {[...session.qualities[media.kind]].sort((a,b)=>profileRank(a)-profileRank(b)).map(q=>
          <SegmentedControl.Item key={q} value={q}>{q}</SegmentedControl.Item>)}
      </SegmentedControl.Root>}
      <div className="selection-actions">
        <Button variant="solid" className="primary" disabled={pending || running} onClick={submit}><Check/>{pending ? "Submitting…" : "Confirm request"}</Button>
        <Hint label="Clear selection"><Button className="clear-selection" aria-label="Clear selection" disabled={pending} onClick={clear}><X/></Button></Hint>
      </div>
      {error && <Callout.Root variant="muted" severity="error" announcement="urgent">{error}</Callout.Root>}
    </Panel>;
  return <section className="title-page">
    <Button className="return" onClick={close}><ArrowLeft size={18}/> Back</Button>
    {media && <div className="title-banner">
      {media.backdrop && <img src={media.backdrop} alt="" className="title-art"/>}
      <div className="thumb"><Poster media={media}/></div>
      <div className="title-copy">
        <h1>{media.title}</h1>
        <div className="title-subtitle">{show ? "TV series" : "Movie"}{!id.startsWith("plex:") &&
          <span> · {show ? "TheTVDB" : "TMDB"} #{id.split(":")[1]}</span>}</div>
        <Metadata media={media}/>
        {media.overview && <p>{media.overview}</p>}
        <div className="actions">
          {!preview && session.mode!=="live" && info && (!show || episodes.length>0) &&
            <Button variant="outlined" className="secondary" disabled={pending} onClick={()=>setPreview(true)}><ArrowDownToLine/>Preview downloads</Button>}
          {!preview && media.plexUrl && <Watch url={media.plexUrl}/>}
          {!preview && !show && !managed && info && !prior.length && <Button variant="solid" className="primary" onClick={()=>setMovie(true)}><Plus/> Request movie</Button>}
          {!preview && managed && !media.plexUrl && !displayed?.transfer && <span className="known"><CircleCheck size={18}/>Already in library</span>}
          {!preview && (drafts.some(d=>d.media.id===id) || related.length>0) &&
            <Button variant="outlined" className="secondary" onClick={history}>View requests</Button>}
        </div>
      </div>
    </div>}
    {!info && !error && <Loading/>}
    {error && !reviewing && <Callout.Root variant="muted" severity="error" announcement="urgent">{error}<Callout.Action onClick={()=>setRetry(n=>n+1)}>Retry</Callout.Action></Callout.Root>}
    {info && preview && <DownloadPreview info={info} close={()=>setPreview(false)}/>}
    {!preview && displayed && <div className="result"><Status job={displayed} demo={demo}/></div>}
    {!preview && show && info && <>
      <div className="season-bar">
        <h2>Seasons</h2>
        <span>{seasons.length} {seasons.length===1?"season":"seasons"} · {episodes.length} {episodes.length===1?"episode":"episodes"}</span>
        {seasons.length>1 && <Button variant="outlined" className="secondary" onClick={()=>setExpanded(expanded.length===seasons.length ? [] : seasons.map(String))}>
          {expanded.length===seasons.length ? "Collapse all" : "Expand all"}
        </Button>}
      </div>
      {info.incomplete && <Callout.Root variant="muted" severity="warning" announcement="polite">Episode guide unavailable. Requests are paused until air dates can be verified.</Callout.Root>}
      {!info.incomplete && !episodes.length && <p>No episodes listed yet.</p>}
      <Accordion.Root variant="clear" multiple value={expanded}
        onValueChange={value=>setExpanded(Array.isArray(value) ? value : [])}>
        {seasons.map(s=>{
          const rows = episodes.filter(e=>e.season===s);
          const downloaded = rows.filter(e=>e.url).length;
          const missing = rows.filter(e=>!e.url && e.eligible).length;
          const upcoming = rows.length - downloaded - missing;
          const nextDay = rows.reduce((next,e)=>{
            if (e.url || e.eligible) return next;
            const day = airDay(e.airDate);
            return day >= today && day < next ? day : next;
          }, Infinity);
          const state = missing ? (downloaded ? "partial" : "missing") : upcoming ? "upcoming" : "complete";
          const Icon = { complete: CircleCheck, partial: CircleDashed, missing: CircleX, upcoming: Clock3 }[state];
          const summary = [downloaded + " downloaded", missing + " missing", upcoming && upcoming + " upcoming"].filter(Boolean).join(", ");
          const choices = eligible.filter(e=>e.season===s);
          const seasonPicks = chosen.filter(e=>e.season===s).map(key);
          const count = seasonPicks.length;
          const existing = rows.filter(e=>e.eligible && requested(e)).length;
          const open = expanded.includes(String(s));
          return <Accordion.Item key={s} className="season-block" value={String(s)}>
            <Accordion.Header>
              <strong>Season {s}</strong>
              <span className="season-total" aria-hidden="true">{downloaded} of {rows.length}</span>
              {count>0 ? <Badge variant="muted" className="picked">{count} selected</Badge> : existing>0 && <Badge variant="muted" className="picked">{existing} requested</Badge>}
              <span className="season-meter" title={summary}>
                <span className="sr-only">{summary}</span>
                <ProgressBar.Root aria-hidden="true">
                  <ProgressBar.Fill value={downloaded / rows.length}/>
                  <ProgressBar.Fill className="upcoming-fill" value={upcoming / rows.length}/>
                </ProgressBar.Root>
                <span aria-hidden="true" className={"season-status "+state}><Icon aria-hidden="true" size={17}/>{missing ? missing+" missing" : upcoming ? upcoming+" upcoming" : "Complete"}</span>
              </span>
              {Number.isFinite(nextDay) && <span className="next-episode">
                {countdown(nextDay,today,"Next episode")}
              </span>}
            </Accordion.Header>
            <Accordion.Content hidden={!open}>
              <SeasonActions>
                {choices.length>0 && <Checkbox variant="solid" className="season-check" aria-label={"Select Season "+s}
                  checked={count===choices.length} indeterminate={count>0 && count<choices.length}
                  disabled={pending} onCheckedChange={checked=>toggle(choices,checked)}/>}
                {session.mode==="live" && choices.length>count &&
                  <SeasonRetry season={s} count={choices.length-count} disabled={pending || running}
                    onRetry={()=>toggle(choices,true)}/>}
              </SeasonActions>
              {open && <CheckBoxGroup variant="solid" aria-label={"Season "+s+" episodes"} disabled={pending}
                value={seasonPicks}
                onValueChange={values=>{
                  setError("");
                  setSelected(prev=>{
                    const next = new Set(prev);
                    for (const row of choices) next.delete(key(row));
                    for (const value of values) next.add(value);
                    return next;
                  });
                }}>
                {rows.map(e=><div className="episode" key={e.number}>
                  {e.eligible && !requested(e) ? <Checkbox value={key(e)} aria-label={"Select Season "+s+" Episode "+e.number}/> : <span/>}
                  <EpisodeStill episode={e}/>
                  <div><strong>{e.title}</strong>
                    {e.airDate && <time>{e.airDate.slice(0,10)}</time>}
                    {e.overview && <p>{e.overview}</p>}
                  </div>
                  {e.url ? <Link className="episode-link" href={e.url} target="_blank" rel="noreferrer" aria-label={"Watch " + e.title}>Watch<ArrowUpRight size={16}/></Link>
                    : !e.eligible ? <span className="future">{countdown(airDay(e.airDate),today)}</span>
                    : requested(e) ? <span className="known"><Check size={16}/>Requested</span>
                    : session.mode==="live" && !selected.has(key(e)) &&
                      <Button variant="outlined" className="secondary" disabled={pending || running}
                        aria-label={"Search again for Season "+s+" Episode "+e.number}
                        onClick={()=>toggle([e],true)}><Search/>Search again</Button>}
                </div>)}
              </CheckBoxGroup>}
            </Accordion.Content>
          </Accordion.Item>;
        })}
      </Accordion.Root>
    </>}
    {review}
  </section>;
}
