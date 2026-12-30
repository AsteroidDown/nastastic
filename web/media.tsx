import { Hint } from "./ui";
import { useEffect, useRef, useState } from "react";
import { Badge, Button, Skeleton, Link } from "@locus-ui/components";
import { Check, ChevronLeft, ChevronRight, CircleCheck, Film, Info, Play, Plus, Sparkles, Star, Tv } from "lucide-react";
import type { Media } from "../src/web/types";

type Open = (media: Media, request?: boolean) => void;
type BrowserProps = { items: Media[]; open: Open; requested: Set<string> };

export function Poster({ media }: { media: Media }) {
  return <PosterImage key={media.poster} src={media.poster} title={media.title}/>;
}

function PosterImage({ src, title }: { src?: string; title: string }) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  if (!src || state === "failed") return <span className="poster-fallback"><Film />{title}</span>;
  return <>
    {state === "loading" && <Skeleton className="poster-loading" variant="shimmer" aria-hidden="true"/>}
    <img src={src} loading="lazy" alt="" aria-busy={state === "loading"}
      onLoad={() => setState("ready")} onError={() => setState("failed")}/>
  </>;
}

export function Watch({ url }: { url: string }) {
  return <Link className="button primary watch" target="_blank" rel="noreferrer" href={url}>
    <span><Play fill="currentColor"/>Watch on Plex</span>
  </Link>;
}

export function Metadata({ media }: { media: Media }) {
  const minutes = media.runtime ?? 0;
  const seasons = media.seasonCount ?? media.seasons?.length;
  const duration = media.kind === "show" && seasons
    ? seasons + (seasons === 1 ? " season" : " seasons")
    : minutes > 0 && (minutes >= 60 ? Math.floor(minutes / 60) + "h " : "") + minutes % 60 + "m";
  return <div className="meta">
    {Boolean(media.rating) && <span className="rating"><Star size={16} fill="currentColor" />{media.rating?.toFixed(1)}</span>}
    {media.year > 0 && <span>{media.year}</span>}
    {duration && <span>{duration}</span>}
    {media.episodeCount !== undefined && <span>{media.episodeCount} {media.episodeCount === 1 ? "episode" : "episodes"}</span>}
    {Boolean(media.genres?.length) && <span>{media.genres?.slice(0, 2).join(", ")}</span>}
  </div>;
}

export function Spotlight({ items, open, requested, autoplay, stopAutoplay }: BrowserProps & { autoplay: boolean; stopAutoplay: () => void }) {
  const [position, setIndex] = useState(0);
  const index = position < items.length ? position : 0;
  const media = items[index];
  const [hovered, setHovered] = useState(false);
  const fill = useRef<HTMLSpanElement>(null);
  const timer = useRef<Animation | null>(null);
  useEffect(() => {
    if (!autoplay || !fill.current) return;
    const animation = fill.current.animate(
      [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }],
      { duration: 10000, fill: "forwards" }
    );
    timer.current = animation;
    animation.onfinish = () => setIndex((index + 1) % items.length);
    return () => {
      animation.onfinish = null;
      animation.cancel();
      timer.current = null;
    };
  }, [autoplay, index, media.id, items.length]);
  useEffect(() => {
    if (!autoplay) return;
    const update = () => {
      if (hovered || document.hidden) timer.current?.pause();
      else timer.current?.play();
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [autoplay, hovered, index, media.id, items.length]);
  const change = (delta: number) => setIndex((index + delta + items.length) % items.length);
  return <section className="hero" aria-label="Recently added titles" onClickCapture={stopAutoplay}
    onPointerEnter={event => { if (event.pointerType === "mouse") setHovered(true); }}
    onPointerLeave={() => setHovered(false)}>
    {media.backdrop && <img key={media.id} className="scene" src={media.backdrop} alt="" fetchPriority="high"
      onError={e => { e.currentTarget.hidden = true; }} />}
    <div className="feature-stack" aria-live={autoplay ? "off" : "polite"}>
      {items.map((media, i) => {
        const managed = media.inLibrary && media.kind === "movie";
        const sent = requested.has(media.id);
        return <div key={media.id} className="feature" inert={i !== index}>
          <div className="eyebrow"><Sparkles size={16}/> Recently Added</div>
          <h1>{media.title}</h1>
          <Metadata media={media} />
          {media.overview && <p>{media.overview}</p>}
          <div className="actions">
            {media.plexUrl ? <Watch url={media.plexUrl}/> : managed ? <span className="known"><CircleCheck size={18}/> In Radarr</span> :
              <Button variant="solid" className="primary" onClick={() => open(media, true)}>
                {sent ? <><Check/> Requested</> : <><Plus/> Request</>}
              </Button>}
            <Button variant="outlined" className="secondary" onClick={() => open(media)}><Info/> More Info</Button>
          </div>
        </div>;
      })}
    </div>
    {items.length > 1 && <>
      <div className="dots">{items.map((item, i) =>
        <button key={item.id} aria-label={"Show " + item.title} aria-current={index === i} onClick={() => setIndex(i)}>
          {index === i && <span className={autoplay ? "slide-track" : "slide-track stopped"}><span ref={fill}/></span>}
        </button>)}
      </div>
      <div className="arrows">
        <Button aria-label="Previous recently added title" onClick={() => change(-1)}><ChevronLeft/></Button>
        <Button aria-label="Next recently added title" onClick={() => change(1)}><ChevronRight/></Button>
      </div>
    </>}
  </section>;
}

function Grid({ items, open, requested, row = false }: BrowserProps & { row?: boolean }) {
  return <div className={row ? "grid rail" : "grid"}>
    {items.map(media => {
      const series = media.kind === "show";
      const managed = media.inLibrary && !series;
      const sent = requested.has(media.id);
      return <article key={media.plexKey ?? media.id} className="card">
        <button className="details" onClick={() => open(media)}>
          <span className="poster">
            <Poster media={media}/>
            <Badge variant="muted" className="kind">{series ? <Tv/> : <Film/>}{series ? "TV" : "Movie"}</Badge>
          </span>
          <strong>{media.title}</strong>
          <span className="subtitle">{[media.year || "", media.genres?.[0]].filter(Boolean).join(" · ")}</span>
        </button>
        {media.plexUrl ? <Hint label="Watch on Plex"><Link href={media.plexUrl} target="_blank" rel="noreferrer" className="quick watch"
          aria-label={"Watch " + media.title + " on Plex"}>
          <Play fill="currentColor"/>
        </Link></Hint> : <Hint label={managed || sent ? "View status" : "Request"}><Button className={"quick" + (managed || sent ? " added" : "")}
          aria-label={(managed || sent ? "View status for " : "Request ") + media.title}
          onClick={() => open(media, !managed && !sent)}>
          {managed || sent ? <Check/> : <Plus/>}
        </Button></Hint>}
      </article>;
    })}
  </div>;
}

const pageSize = 48;

export function PagedGrid({ items, ...props }: BrowserProps) {
  const [page, setPage] = useState(1);
  const total = Math.ceil(items.length / pageSize);
  const current = Math.min(page, total);
  function go(next: number) {
    setPage(next);
    window.scrollTo(0, 0);
  }
  return <>
    <Grid items={items.slice((current - 1) * pageSize, current * pageSize)} {...props}/>
    {total > 1 && <div className="pager">
      <Button variant="outlined" className="secondary" disabled={current === 1} onClick={() => go(current - 1)} aria-label="Previous page"><ChevronLeft/></Button>
      <span aria-live="polite">Page {current} of {total}</span>
      <Button variant="outlined" className="secondary" disabled={current === total} onClick={() => go(current + 1)} aria-label="Next page"><ChevronRight/></Button>
    </div>}
  </>;
}

export function Shelf({ title, icon, onView, ...props }: BrowserProps & {
  title: string; icon: React.ReactNode; onView: () => void;
}) {
  const section = useRef<HTMLElement>(null);
  function scroll(direction: number) {
    const rail = section.current?.querySelector(".rail");
    if (!rail) return;
    const end = rail.scrollWidth - rail.clientWidth;
    const step = rail.clientWidth + parseFloat(getComputedStyle(rail).columnGap);
    const wrap = direction < 0 ? rail.scrollLeft <= 1 : rail.scrollLeft >= end - 1;
    rail.scrollTo({ left: wrap ? (direction < 0 ? end : 0) : rail.scrollLeft + direction * step });
  }
  if (!props.items.length) return null;
  return <section ref={section} className="shelf">
    <div className="section-heading">
      <h2>{icon}{title}</h2>
      <Button className="view" onClick={onView}>View all <ChevronRight size={16}/></Button>
      {props.items.length > 6 && <div className="arrows">
        <Button aria-label={"Previous " + title} onClick={() => scroll(-1)}><ChevronLeft/></Button>
        <Button aria-label={"Next " + title} onClick={() => scroll(1)}><ChevronRight/></Button>
      </div>}
    </div>
    <Grid {...props} items={props.items.slice(0, 24)} row />
  </section>;
}
