import { useEffect, useState } from "react";
import { Accordion, Badge, Button, Panel, ProgressBar } from "@locus-ui/components";
import { ArrowDownToLine, Check, CircleAlert, CircleCheck, Film, LoaderCircle, Package, Pause, Play, RotateCcw, Search, X } from "lucide-react";
import type { Episode, TitleInfo } from "../src/web/types";
import "./downloads.css";

export function EpisodeStill({ episode }: { episode: Episode }) {
  return <span className="episode-still">
    <Film size={22} aria-hidden="true"/>
    {episode.image && <img key={episode.image} src={episode.image} alt="" loading="lazy" decoding="async"
      onError={event=>{event.currentTarget.hidden=true;}}/>}
    <span className="ep-num">E{String(episode.number).padStart(2,"0")}</span>
  </span>;
}

type Transfer =
  | { state:"Downloading"; percent:number; seconds:number }
  | { state:"Requested" | "Searching" | "Importing" | "Available" | "Failed" | "Missing" };

function progress(start:number, duration:number, elapsed:number): Transfer {
  const remaining = (100-start)*duration/100 - elapsed;
  if (remaining <= 0) return {state: remaining <= -5 ? "Available" : "Importing"};
  return {state:"Downloading", percent:Math.floor(start + elapsed * 100 / duration), seconds:Math.ceil(remaining)};
}

// A fixed timeline keeps pack rows synchronized and makes pause/replay deterministic.
function sample(index:number, elapsed:number): Transfer {
  switch (index % 10) {
    case 0: return progress(68,150,elapsed);
    case 1: return progress(31,210,elapsed);
    case 2: return {state:"Available"};
    case 3: return elapsed<20 ? {state:"Searching"} : progress(0,90,elapsed-20);
    case 4: return {state:elapsed<15 ? "Importing" : "Available"};
    case 5: return {state:"Failed"};
    case 6: return {state:"Requested"};
    case 7: return {state:"Missing"};
    default: return {state:"Available"};
  }
}

function TransferStatus({transfer, label}:{transfer:Transfer; label:string}) {
  const {state} = transfer;
  if (state === "Downloading") {
    const {percent,seconds} = transfer;
    return <div className="transfer">
      <div><ArrowDownToLine size={15}/>Downloading <strong>{percent}%</strong></div>
      <div role="progressbar" aria-label={label} aria-valuenow={percent}>
        <ProgressBar.Root value={percent/100}/>
      </div>
      <small>{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,"0")} remaining</small>
    </div>;
  }
  const Icon = {Searching:LoaderCircle,Importing:Package,Available:CircleCheck,Failed:CircleAlert,Requested:Check,Missing:CircleAlert}[state];
  return <span className="transfer-state" data-stage={state}>
    <Icon size={17} className={state==="Searching" ? "loading" : undefined}/>{state}
  </span>;
}

export function SeasonRetry({season, count, disabled, onRetry}:{
  season:number; count:number; disabled?:boolean; onRetry:()=>void;
}) {
  if (!count) return null;
  const label = "Search again for "+count+" missing or failed episode"+(count===1?"":"s")+" in Season "+season;
  return <Button className="secondary season-retry" disabled={disabled} aria-label={label} title={label}
    onClick={onRetry}><Search size={15}/>Search again ({count})</Button>;
}

function summarize(transfers:Transfer[]) {
  const total = transfers.length;
  const ready = transfers.filter(t=>t.state==="Available").length;
  const active = transfers.filter(t=>t.state==="Downloading" || t.state==="Importing").length;
  const fraction = transfers.reduce((sum,t)=>sum+(t.state==="Downloading"?t.percent/100:t.state==="Importing"?1:0),0);
  const percent = Math.round(100*(ready+fraction)/total);
  const summary = ready+" available, "+active+" in progress, "+(total-ready-active)+" remaining";
  return {total,ready,active,fraction,percent,summary};
}

export function RequestProgress({label,ready,total,fraction=0}:{label:string;ready:number;total:number;fraction?:number}) {
  const value = Math.round((ready+fraction)*100/total);
  return <div className="request-meter" role="progressbar" aria-label={label+" progress"} aria-valuenow={value}>
    <ProgressBar.Root>
      <ProgressBar.Fill value={ready/total} className="ready-fill"/>
      <ProgressBar.Fill value={fraction/total}/>
    </ProgressBar.Root>
    <span>{value}%</span>
  </div>;
}

export function RequestPreview({label,picks,elapsed,movie}:{
  label:string; picks?:[number,number][]; elapsed:number; movie:boolean;
}) {
  if (!picks?.length) return <TransferStatus label={label} transfer={progress(movie?47:42,movie?210:180,elapsed)}/>;
  const transfers = picks.map(([,number])=>sample(number-1,elapsed));
  if (transfers.length===1) return <TransferStatus label={label} transfer={transfers[0]}/>;
  const {total,ready,fraction} = summarize(transfers);
  const counts = new Map<string,number>();
  for (const {state} of transfers) counts.set(state,(counts.get(state) ?? 0)+1);
  return <>
    <RequestProgress label={label} ready={ready} total={total} fraction={fraction}/>
    <div className="request-states">
      {[...counts].map(([state,n])=><span key={state} data-stage={state}>{n} {state.toLowerCase()}</span>)}
    </div>
  </>;
}

function PreviewSeason({season, rows, elapsed, pack, open, toggle, retries, retry}:{
  retries:Record<string,number>; retry:(keys:string[])=>void;
  season:number; rows:Episode[]; elapsed:number; pack:boolean; open:boolean; toggle:()=>void;
}) {
  const shared = pack ? progress(42,180,elapsed) : undefined;
  const key = (episode:Episode) => season + ":" + episode.number;
  const transfers = rows.map((e,i):Transfer=>{
    if (shared) return shared;
    const started = retries[key(e)];
    if (started === undefined) return sample(i,elapsed);
    const age = elapsed - started;
    return age < 3 ? {state:"Searching"} : progress(0,30,age-3);
  });
  const retryable = new Set(rows.filter((_,i)=>["Failed","Missing"].includes(transfers[i].state)).map(key));
  const {total,ready,active,fraction,percent,summary} = summarize(transfers);
  return <div className="season-block">
    <SeasonRetry season={season} count={retryable.size} onRetry={()=>{
      retry([...retryable]);
      if (!open) toggle();
    }}/>
    <Accordion.Root variant="clear" value={open ? String(season) : ""} onValueChange={toggle}>
      <Accordion.Item value={String(season)}>
        <Accordion.Header aria-expanded={open}>
          <strong>Season {season}</strong>
          <span className="season-total">{ready} of {total} available</span>
          <span className="season-meter" role="progressbar" aria-label={"Season "+season+" progress"}
            aria-valuenow={percent} aria-valuetext={summary} title={summary}>
            <ProgressBar.Root>
              <ProgressBar.Fill value={ready/total} className="ready-fill"/>
              <ProgressBar.Fill value={fraction/total}/>
            </ProgressBar.Root>
            <span className="season-status">{shared ? "Pack" : active+" active"} · {percent}%</span>
          </span>
        </Accordion.Header>
        <Accordion.Content hidden={!open}>
          {open && rows.map((e,i)=><div className="episode" key={e.number}>
            <span/><EpisodeStill episode={e}/>
            <div><strong>{e.title}</strong>
              {e.airDate && <time>{e.airDate.slice(0,10)}</time>}
              {e.overview && <p>{e.overview}</p>}
            </div>
            {retryable.has(key(e)) ?
              <div className="transfer-retry">
                <TransferStatus transfer={transfers[i]} label={e.title}/>
                <Button className="secondary" aria-label={"Search again for Season "+season+" Episode "+e.number}
                  onClick={()=>retry([key(e)])}><Search/>Search again</Button>
              </div> : <TransferStatus transfer={transfers[i]} label={e.title}/>}
          </div>)}
        </Accordion.Content>
      </Accordion.Item>
    </Accordion.Root>
  </div>;
}

export function DownloadPreview({info,close}:{info:TitleInfo;close:()=>void}) {
  const [elapsed,setElapsed] = useState(0);
  const [paused,setPaused] = useState(false);
  const [retries,setRetries] = useState<Record<string,number>>({});
  function resetTimeline() {
    setElapsed(0);
    setRetries({});
  }
  const [pack,setPack] = useState(false);
  const seasons = [...new Set(info.episodes.map(e=>e.season))].sort((a,b)=>b-a);
  const [expanded,setExpanded] = useState([seasons[0]]);
  const show = info.media.kind==="show";
  useEffect(()=>{
    if(paused) return;
    const interval = window.setInterval(()=>setElapsed(t=>t+1),1000);
    return ()=>window.clearInterval(interval);
  },[paused]);
  return <section className="download-preview" aria-label="Download preview">
    <Panel className="preview-controls">
      <div><Badge className="preview-label">Preview</Badge><strong>Download progress</strong>
        <p>Simulated activity · No downloads will start</p>
      </div>
      <div className="actions">
        {show && <div className="preview-mode" role="group" aria-label="Download type">
          {["Episodes","Season pack"].map((name,i)=><Button key={name}
            aria-pressed={pack===!!i} onClick={()=>{setPack(!!i);resetTimeline();}}>{name}</Button>)}
        </div>}
        <Button className="secondary" aria-label={paused?"Resume preview":"Pause preview"} onClick={()=>setPaused(!paused)}>{paused?<Play/>:<Pause/>}</Button>
        <Button className="secondary" aria-label="Restart preview" onClick={()=>{resetTimeline();setPaused(false);}}><RotateCcw/></Button>
        <Button className="secondary" onClick={close}><X/>Exit preview</Button>
      </div>
    </Panel>
    {show ? <>
      <div className="transfer-key"><span>Available</span><span>Downloading</span><span>Remaining</span></div>
      {seasons.map(s=><PreviewSeason key={s} season={s} rows={info.episodes.filter(e=>e.season===s)}
        retries={retries} retry={keys=>setRetries(prev=>{
          const next = {...prev};
          for (const key of keys) next[key] = elapsed;
          return next;
        })}
        elapsed={elapsed} pack={pack} open={expanded.includes(s)}
        toggle={()=>setExpanded(prev=>prev.includes(s)?prev.filter(n=>n!==s):[...prev,s])}/>)}
    </> : <div className="movie-transfer"><strong>{info.media.title}</strong>
      <TransferStatus label={info.media.title} transfer={progress(47,210,elapsed)}/>
    </div>}
  </section>;
}
