import { useEffect, useMemo, useState } from "react";
import { Button, Callout, SegmentedControl } from "@locus-ui/components";
import { CalendarDays, ChevronLeft, ChevronRight, Film, List, Tv, LoaderCircle, X } from "lucide-react";
import type { Episode, Media } from "../src/web/types";
import { schedule } from "./api";
import { Poster } from "./media";
import "./calendar.css";

type Release = { media:Media; episode?:Episode; day:string };
const pad = (n:number)=>String(n).padStart(2,"0");
const key = (d:Date)=>[d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join("-");
const local = (day:string)=>new Date(day+"T12:00:00");
const display = (day:string, options:Intl.DateTimeFormatOptions)=>local(day).toLocaleDateString("en-US",options);

function rangeEnd(today:string) {
  const d = local(today);
  const last = new Date(d.getFullYear(),d.getMonth()+4,0);
  last.setDate(Math.min(last.getDate(),d.getDate()));
  return key(last);
}

type Open = (media:Media,configure?:boolean,season?:number,episode?:number)=>void;
function Month({today,end,byDay,selected,select,full,offset,changeMonth,open}:{
  today:string; end:string; byDay:Map<string,Release[]>; selected:string; select:(day:string)=>void;
  full:boolean; offset:number; changeMonth:(n:number)=>void; open:Open;
}) {
  const now = local(today);
  const month = new Date(now.getFullYear(),now.getMonth()+offset,1);
  const date = (n:number)=>new Date(month.getFullYear(),month.getMonth(),n);
  const length = new Date(month.getFullYear(),month.getMonth()+1,0).getDate();
  const count = Math.ceil((month.getDay()+length)/7)*7;
  const weekdays = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  return <aside className={full?"release-board":"release-month"} aria-label="Choose a date">
    <div className="month-controls">
      <Button aria-label="Previous month" disabled={!offset} onClick={()=>changeMonth(offset-1)}><ChevronLeft/></Button>
      <strong aria-live="polite">{display(key(month),{month:"long",year:"numeric"})}</strong>
      <Button aria-label="Next month" disabled={key(date(length+1))>=end} onClick={()=>changeMonth(offset+1)}><ChevronRight/></Button>
    </div>
    {full ? <div className="board-grid">
      {weekdays.map(d=><span className="board-weekday" key={d}>{d}</span>)}
      {Array.from({length:count},(_,i)=>{
        const n = i-month.getDay()+1;
        const day = key(date(n));
        const rows = byDay.get(day) ?? [];
        const outside = n<1 || n>length;
        const label = display(day,{dateStyle:"long"});
        return <div key={day} className="board-day" aria-current={day===today?"date":undefined}
          data-muted={outside || day<today || day>=end}>
          {!outside && <>
            {rows.length ? <button className="board-date" aria-label={label+", "+rows.length+(rows.length===1?" release":" releases")}
              onClick={()=>select(day)}>{n}<span>{rows.length}</span></button> : <span className="board-date">{n}</span>}
            {rows.slice(0,2).map(({media,episode})=>{
              const detail = episode ? "S"+pad(episode.season)+"E"+pad(episode.number) : "Movie";
              const name = [media.title,detail,episode?.title,label].filter(Boolean).join(" · ");
              return <button key={name} className={"board-event "+media.kind} title={name} aria-label={name}
                onClick={()=>open(media,false,episode?.season,episode?.number)}>
                <strong>{media.title}</strong><span>{detail}{episode && " · "+episode.title}</span>
              </button>;
            })}
            {rows.length>2 && <button className="board-more" onClick={()=>select(day)}>+{rows.length-2} more</button>}
          </>}
        </div>;
      })}
    </div> : <>
    <div className="month-grid">
      {["Su","Mo","Tu","We","Th","Fr","Sa"].map(d=><span key={d}>{d}</span>)}
      {Array.from({length},(_,i)=>{
        const day = key(date(i+1));
        const marked = byDay.has(day);
        return <button key={day} style={i===0?{gridColumnStart:month.getDay()+1}:undefined}
          aria-label={display(day,{dateStyle:"long"})+(marked?", releases":"")}
          aria-current={day===today?"date":undefined} aria-pressed={selected===day}
          disabled={day<today || day>=end} className={marked?"has-release":""}
          onClick={()=>select(day===selected?"":day)}>{i+1}</button>;
      })}
    </div>
    <div className="month-key">Scheduled release</div>
    </>}
  </aside>;
}

export function ReleaseCalendar({items,open}:{items:Media[];open:Open}) {
  const [today,setToday] = useState(()=>key(new Date()));
  const end = rangeEnd(today);
  const [mobile,setMobile] = useState(()=>window.matchMedia("(max-width:760px)").matches);
  useEffect(()=>{
    const query = window.matchMedia("(max-width:760px)");
    const update = ()=>setMobile(query.matches);
    update();
    query.addEventListener("change",update);
    return ()=>query.removeEventListener("change",update);
  },[]);
  const [monthView,setFull] = useState(()=>sessionStorage.getItem("calendar-view")==="month");
  const [offset,setOffset] = useState(0);
  function view(month:boolean) {
    setFull(month);
    sessionStorage.setItem("calendar-view",month?"month":"agenda");
  }
  const [desktopDay,select] = useState("");
  const full = !mobile && monthView;
  const selected = mobile ? "" : desktopDay;
  const [filter,setFilter] = useState("All");
  const [guides,setGuides] = useState<Record<string,Episode[]|null>>({});
  const [retry,setRetry] = useState(0);
  const library = useMemo(()=>items.filter(m=>m.plexKey),[items]);
  // A background library refresh should not restart an unchanged batch.
  const ids = library.filter(m=>m.kind==="show" && m.id.startsWith("show:")).map(m=>m.id).sort().join(",");
  useEffect(()=>{
    const midnight = new Date();
    midnight.setHours(24,0,0,0);
    const timer = window.setTimeout(()=>{ setToday(key(new Date())); select(""); setOffset(0); },midnight.getTime()-Date.now());
    return ()=>window.clearTimeout(timer);
  },[today]);
  useEffect(()=>{
    const control = new AbortController();
    const queue = ids.split(",").filter(Boolean);
    setGuides({});
    async function worker() {
      while (queue.length && !control.signal.aborted) {
        const id = queue.shift()!;
        const episodes = await schedule(id,control.signal).catch(()=>null);
        if (!control.signal.aborted) setGuides(prev=>({...prev,[id]:episodes}));
      }
    }
    for (let i=0;i<4;i++) void worker();
    return ()=>control.abort();
  },[ids,retry,today]);

  const releases:Release[] = [];
  let pending=0, failed=0, unmatched=0;
  for (const media of library) {
    if (media.kind==="movie") {
      const day = media.releaseDate;
      if (filter!=="TV Shows" && day && day>=today && day<end) releases.push({media,day});
    } else if (filter!=="Movies") {
      if (!media.id.startsWith("show:")) { unmatched++; continue; }
      const episodes = guides[media.id];
      if (episodes===null) { failed++; continue; }
      if (!episodes) { pending++; continue; }
      for (const episode of episodes) {
        const day = episode.airDate?.slice(0,10);
        if (day && day>=today && day<end) releases.push({media,episode,day});
      }
    }
  }
  releases.sort((a,b)=>a.day.localeCompare(b.day)||a.media.title.localeCompare(b.media.title)||
    (a.episode?.season??0)-(b.episode?.season??0)||(a.episode?.number??0)-(b.episode?.number??0));
  const byDay = new Map<string,Release[]>();
  for (const release of releases) {
    const group = byDay.get(release.day) ?? [];
    group.push(release);
    byDay.set(release.day,group);
  }
  const visible = selected ? releases.filter(r=>r.day===selected) : releases;
  const now = local(today);
  const monthKey = key(new Date(now.getFullYear(),now.getMonth()+offset,1)).slice(0,7);
  const last = local(end);
  last.setDate(last.getDate()-1);
  return <section className="release-calendar">
    <div className="release-heading">
      <div><h1>Calendar</h1><p>{display(today,{month:"short",day:"numeric"})} – {display(key(last),{dateStyle:"medium"})}</p></div>
      {!mobile && <SegmentedControl.Root variant="muted" className="release-filters view-choice" aria-label="Calendar view" value={full?"month":"list"} onValueChange={value=>view(value==="month")}>
        <SegmentedControl.Item value="list" icon={<List/>}>List</SegmentedControl.Item>
        <SegmentedControl.Item value="month" icon={<CalendarDays/>}>Month</SegmentedControl.Item>
      </SegmentedControl.Root>}
      <SegmentedControl.Root variant="muted" className="release-filters" aria-label="Release type" value={filter} onValueChange={setFilter}>
        {["All","Movies","TV Shows"].map(label=><SegmentedControl.Item key={label} value={label}>{label}</SegmentedControl.Item>)}
      </SegmentedControl.Root>
    </div>
    <div className={full?"release-full":"release-layout"}>
      {!mobile && <Month today={today} end={end} byDay={byDay} selected={selected} full={full} open={open}
        offset={offset} changeMonth={n=>{setOffset(n);select("");}}
        select={day=>{
          select(day);
          if (full) view(false);
        }}/>}
      {full && <div className="board-key">
        <span>TV episode</span><span>Movie</span>
        <small>Tap a release count to list that day’s releases.</small>
        <Button variant="clear" onClick={()=>{setOffset(0);select("");}}>Today</Button>
      </div>}
      <div className="release-agenda">
        {pending>0 && <p role="status"><LoaderCircle className="loading" size={16}/>Checking {pending} {pending===1?"show":"shows"}…</p>}
        {failed>0 && <Callout.Root variant="muted" severity="warning" announcement="polite">
          Couldn’t load {failed} {failed===1?"schedule":"schedules"}.
          <Callout.Action onClick={()=>setRetry(retry+1)}>Retry</Callout.Action>
        </Callout.Root>}
        {unmatched>0 && <p>{unmatched} {unmatched===1?"show has":"shows have"} no TVDB match.</p>}
        {full && !pending && !releases.some(r=>r.day.startsWith(monthKey)) &&
          <p>No matching releases this month.</p>}
        {!full && <>
        {selected && <Button variant="outlined" className="secondary" onClick={()=>select("")}>{display(selected,{dateStyle:"medium"})}<X size={15}/></Button>}
        {!pending && !visible.length && <div className="empty"><CalendarDays/><h2>No scheduled releases</h2>
          {selected?"Choose another date or clear the date filter.":"No matching release dates in your Plex library for this period."}</div>}
        {visible.map(({media,episode,day},i)=>{
          const Icon = episode?Tv:Film;
          return <div key={[media.id,episode?.season,episode?.number].join("-")}>
            {visible[i-1]?.day!==day && <h2><time dateTime={day}>{day===today?"Today":display(day,{weekday:"long"})}</time>
              {display(day,{month:"long",day:"numeric"})}</h2>}
            <button className="release-row" onClick={()=>open(media,false,episode?.season,episode?.number)}>
              <span className="thumb"><Poster media={media}/></span>
              <span><strong>{media.title}</strong>
                <span className="release-detail">{episode?<><b>S{pad(episode.season)}E{pad(episode.number)}</b> {episode.title}</>:media.genres?.join(", ")}</span>
              </span>
              <span className="release-kind"><Icon size={16}/>{episode?"TV":"Movie"}</span><ChevronRight size={18}/>
            </button>
          </div>;
        })}
        </>}
      </div>
    </div>
  </section>;
}
