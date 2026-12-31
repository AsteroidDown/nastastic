import "@fontsource-variable/inter/wght.css";
import { Button, Dropdown, Input, Theme, Callout, Link } from "@locus-ui/components";
import {
  ArrowUpRight,
  CalendarDays,
  ChevronDown,
  Clock3,
  Compass,
  Film,
  Inbox,
  LoaderCircle,
  LogOut,
  Search,
  Server,
  TrendingUp,
  Tv,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { withAvailability } from "../src/web/search";
import type { Draft, Job, Media, Selection, Session } from "../src/web/types";
import { Loading, Hint } from "./ui";
import * as api from "./api";
import { ReleaseCalendar } from "./calendar";
import { Collection, type CollectionOptions } from "./collection";
import { Shelf, Spotlight } from "./media";
import { active, Details, History } from "./requests";
import { SearchResults } from "./search";
import "./style.css";

const navigation = [
  ["discover", "Discover", Compass],
  ["movies", "Movies", Film],
  ["shows", "TV Shows", Tv],
  ["calendar", "Calendar", CalendarDays],
  ["requests", "Requests", Inbox],
] as const;
const brand = (
  <>
    <img src="/mark.svg" alt="" />
    NAStastic
  </>
);

function SignIn({
  reason,
  session,
  onSelect,
}: {
  reason: string;
  session?: Session;
  onSelect: (result: Session) => void;
}) {
  const servers = session?.servers ?? [];
  const choosing = servers.length > 0;
  const [connecting, setConnecting] = useState<string>();
  const [error, setError] = useState(reason);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    document.title = choosing
      ? "NAStastic · Choose a server"
      : "NAStastic · Sign in";
  }, [choosing]);
  async function select(id: string) {
    setConnecting(id);
    setError("");
    try {
      onSelect(await api.selectServer(id));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setConnecting(undefined);
    }
  }
  async function signIn() {
    setError("");
    setPending(true);
    try {
      const { url } = await api.startPlex();
      sessionStorage.setItem(
        "returnTitle",
        location.hash.startsWith("#title/") ? location.hash : "",
      );
      window.location.assign(url);
    } catch (err) {
      setError((err as Error).message);
      setPending(false);
    }
  }
  return (
    <main className="center gateway">
      <section className="signin">
        <h1 className="brand">{brand}</h1>
        {choosing ? (
          <>
            <p>
              Choose the Plex server to connect. NAStastic will save your choice
              on this device.
            </p>
            <div className="server-list">
              {servers.map(({ id, name }) => (
                <Button
                  variant="outlined"
                  className="secondary"
                  key={id}
                  onClick={() => select(id)}
                  disabled={pending || !!connecting}
                >
                  {connecting === id ? (
                    <LoaderCircle className="loading" />
                  ) : (
                    <Server />
                  )}
                  {name}
                  {servers.some(
                    (other) => other.id !== id && other.name === name,
                  ) && <small>…{id.slice(-6)}</small>}
                </Button>
              ))}
            </div>
            {connecting && (
              <p role="status">Connecting and loading your library…</p>
            )}
          </>
        ) : session?.setup ? (
          <>
            <p>
              Sign in as the Plex server owner. If you own one server, NAStastic
              will connect automatically. If you own several, you can choose
              one.
            </p>
            <p className="hint">
              Your server choice stays on this device. Requests are saved
              locally.
            </p>
          </>
        ) : (
          <p>Sign in with a Plex account that has access to this server.</p>
        )}
        {error && <Callout.Root variant="muted" severity="error" announcement="urgent">{error}</Callout.Root>}
        {(!choosing || error) && (
          <Button
            className="plex-login"
            onClick={signIn}
            disabled={pending || !!connecting}
          >
            {pending ? (
              <>
                Connecting to Plex <LoaderCircle className="loading" />
              </>
            ) : (
              <>
                Sign in with Plex <ArrowUpRight />
              </>
            )}
          </Button>
        )}
      </section>
    </main>
  );
}

function App() {
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [returning] = useState(
    () => new URLSearchParams(location.search).get("plex") === "return",
  );
  useEffect(() => {
    // A PIN can only be used once. Remove the return marker before resolving it.
    if (returning) {
      const route = sessionStorage.getItem("returnTitle") ?? "";
      sessionStorage.removeItem("returnTitle");
      history.replaceState(
        null,
        "",
        location.pathname +
          (/^#title\/(show|movie|plex):\d+$/.test(route) ? route : ""),
      );
      api
        .finishPlex()
        .then(setSession)
        .catch((err) => setReason(err.message));
    } else {
      api
        .session()
        .then(setSession)
        .catch((err) => setError(err.message));
    }
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) location.reload();
    };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, [returning]);
  if (error)
    return (
      <div className="center">
        <Callout.Root variant="muted" severity="error" announcement="urgent">
          {error}
          <Callout.Action onClick={() => location.reload()}>Retry</Callout.Action>
        </Callout.Root>
      </div>
    );
  if (reason || (session && !session.authenticated)) {
    return <SignIn reason={reason} session={session} onSelect={setSession} />;
  }
  if (!session)
    return (
      <div className="center gateway" role="status">
        <LoaderCircle className="loading" aria-label="Loading" />
        {returning && (
          <p>
            Connecting to Plex…
            <br />
            Large libraries may take a moment to load.
          </p>
        )}
      </div>
    );
  return (
    <Library
      session={session}
      logout={() =>
        api
          .logout()
          .then(setSession)
          .catch(() => setError("Sign out failed."))
      }
    />
  );
}

function Library({
  session,
  logout,
}: {
  session: Session;
  logout: () => void;
}) {
  const demo = session.mode === "demo";
  const [autoplay, setAutoplay] = useState(
    () => !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [page, setPage] = useState(location.hash.slice(1) || "discover");
  const [search, setSearch] = useState("");
  const [catalog, setCatalog] = useState<Media[]>();
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draftsError, setDraftsError] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [jobsError, setJobsError] = useState(false);
  const titleId = page.startsWith("title/") ? page.slice(6) : "";
  const [seed, setSeed] = useState<Media>();
  const input = useRef<HTMLInputElement>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const query = search.trim();
  const searching = query !== "";
  const drafting = session.mode === "plex";
  const requests = page === "requests" && !searching;
  const liveProgress = session.mode === "live" && (requests || (!searching && titleId.startsWith("movie:")));
  const running = jobs.some((job) => job.status === "searching");

  function reset() {
    setSearch("");
    setSeed(undefined);
    setAccountOpen(false);
    window.scrollTo(0, 0);
  }
  function go(to: string) {
    reset();
    location.hash = to;
  }
  useEffect(() => {
    function change() {
      reset();
      setSearch(history.state?.query ?? "");
      setPage(location.hash.slice(1) || "discover");
    }
    function keydown(e: KeyboardEvent) {
      if (
        e.key === "/" &&
        document.activeElement !== input.current &&
        !e.metaKey &&
        !e.ctrlKey
      ) {
        e.preventDefault();
        input.current?.focus();
      }
      if (e.key === "Escape" && !e.defaultPrevented) {
        setSearch("");
        input.current?.blur();
      }
    }
    window.addEventListener("hashchange", change);
    window.addEventListener("keydown", keydown);
    return () => {
      window.removeEventListener("hashchange", change);
      window.removeEventListener("keydown", keydown);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function load() {
      if (!demo && document.hidden) {
        document.addEventListener("visibilitychange", load, { once: true });
        return;
      }
      try {
        const items = await api.titles("", controller.signal);
        if (!controller.signal.aborted) {
          setCatalog(items);
          setError("");
        }
      } catch (err) {
        if (!controller.signal.aborted) setError((err as Error).message);
      }
      if (!demo && !controller.signal.aborted)
        timer = window.setTimeout(load, 60000);
    }
    load();
    return () => {
      clearTimeout(timer);
      controller.abort();
      document.removeEventListener("visibilitychange", load);
    };
  }, [retry, demo]);

  useEffect(() => {
    if (demo) return;
    let stopped = false;
    api
      .drafts()
      .then((saved) => {
        if (!stopped) {
          setDrafts(saved);
          setDraftsError(false);
        }
      })
      .catch(() => {
        if (!stopped) setDraftsError(true);
      });
    return () => {
      stopped = true;
    };
  }, [demo, requests]);

  useEffect(() => {
    let disposed = false;
    let timer: number;
    async function refresh() {
      try {
        const updated = await api.jobs(liveProgress);
        if (!disposed) {
          setJobs(updated);
          setJobsError(false);
        }
      } catch {
        if (!disposed) setJobsError(true);
      }
      if (!disposed) timer = window.setTimeout(refresh, running ? 1600 : liveProgress ? 3000 : 30000);
    }
    refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [running, requests, liveProgress, jobs[0]?.id]);

  function open(
    media: Media,
    configure = false,
    initialSeason?: Selection["season"],
    initialEpisode?: number,
    initialPicks?: Selection["picks"],
  ) {
    history.replaceState({ query: search }, "");
    const route = "title/" + media.id;
    history.pushState(
      {
        fromLibrary: true,
        configure,
        initialSeason,
        initialEpisode,
        initialPicks,
      },
      "",
      "#" + route,
    );
    reset();
    setSeed(media);
    setPage(route);
  }
  const byId = useMemo(() => new Map(catalog?.map(item => [item.id, item])), [catalog]);
  const saved = useMemo(() => {
    return drafts.map((draft) => ({
      ...draft,
      media: withAvailability(draft.media, byId.get(draft.media.id)),
    }));
  }, [drafts, byId]);
  const requested = new Set([
    ...jobs.filter(job => job.mine !== false && active(job)).map((job) => job.media.id),
    ...drafts.map((draft) => draft.media.id),
  ]);
  const common = { open, requested };
  const { titles, spotlight, lists } = useMemo(() => {
    const titles = catalog ?? [];
    return {
      titles,
      spotlight: titles.filter((item) => item.backdrop).slice(0, 4),
      lists: {
        movies: titles.filter((item) => item.kind === "movie"),
        shows: titles.filter((item) => item.kind === "show"),
        trending: demo ? titles.slice(4).filter((item) => !item.inLibrary) : [],
        recent: demo ? titles.filter((item) => item.inLibrary) : titles,
      },
    };
  }, [catalog, demo]);
  const headings = {
    movies: "Movies",
    shows: "TV Shows",
    trending: "Trending Now",
    recent: demo ? "Recently Added" : "Recently Added on Plex",
  };
  const list = Object.hasOwn(lists, page)
    ? (page as keyof typeof lists)
    : undefined;
  const [options, setOptions] = useState<Record<string, CollectionOptions>>({});
  const loading = !catalog;
  const heading = searching
    ? "Search results"
    : list
      ? headings[list]
      : page === "calendar" ? "Calendar" : "Discover";
  useEffect(() => {
    document.title = "NAStastic · " + (requests ? "Requests" : heading);
  }, [requests, heading]);

  return (
    <>
      <header>
        <div className="wrap bar">
          <Link className="brand" href="#discover" onClick={reset}>
            {brand}
          </Link>
          <nav aria-label="Main">
            {navigation.map(([id, text, Icon]) => (
              <Link
                key={id}
                href={"#" + id}
                onClick={reset}
                aria-current={
                  !searching &&
                  (page === id ||
                    (id === "discover" &&
                      ["recent", "trending"].includes(page)))
                    ? "page"
                    : undefined
                }
              >
                <Icon />
                {text}
              </Link>
            ))}
          </nav>
          <Input.Root
            variant="muted"
            ref={input}
            className="search"
            placeholder="Search movies & TV shows"
            title="Search by name or TVDB ID, e.g. tvdb:371980"
            aria-label="Search movies and TV shows"
            value={search}
            maxLength={128}
            onChange={(e) => {
              if (titleId) {
                history.replaceState(null, "", "#discover");
                setPage("discover");
              }
              setSearch(e.target.value);
              window.scrollTo(0, 0);
            }}
            startSlot={<Search size={18} />}
            endSlot={
              search ? (
                <Hint label="Clear search">
                  <Button
                    className="clear-search"
                    onClick={() => {
                      setSearch("");
                      input.current?.focus();
                    }}
                    aria-label="Clear search"
                  >
                    <X size={16} />
                  </Button>
                </Hint>
              ) : (
                <kbd>/</kbd>
              )
            }
          />
          <Dropdown.Root variant="outlined" open={accountOpen} onOpenChange={setAccountOpen}>
            <Dropdown.Trigger className="account" aria-label="Account">
              {demo ? (
                <img src="/avatar.svg" alt="" />
              ) : (
                <span className="avatar">
                  {session.name?.charAt(0).toUpperCase() || "P"}
                </span>
              )}
              <ChevronDown size={16} />
            </Dropdown.Trigger>
            <Dropdown.Content mode="custom" align="end" className="account-panel">
              <strong>{demo ? "Demo mode" : session.name}</strong>
              <p>
                {demo
                  ? "Sample titles and simulated requests. No downloads will start."
                  : "Signed in with Plex"}
              </p>
              {!demo && (
                <Button variant="clear" onClick={logout}>
                  <LogOut size={16} />
                  Sign out
                </Button>
              )}
            </Dropdown.Content>
          </Dropdown.Root>
        </div>
      </header>
      <main className="wrap">
        {jobsError && (
          <Callout.Root variant="muted" severity="error" announcement="urgent">Couldn’t refresh requests. Reconnecting…</Callout.Root>
        )}
        {draftsError && (
          <Callout.Root variant="muted" severity="error" announcement="urgent">Couldn’t load requests. Reopen Requests to retry.</Callout.Root>
        )}
        {titleId && !searching ? (
          <Details
            key={titleId}
            id={titleId}
            seed={
              seed?.id === titleId ? seed : titles.find((t) => t.id === titleId)
            }
            initialSeason={history.state?.initialSeason}
            initialEpisode={history.state?.initialEpisode}
            initialPicks={history.state?.initialPicks}
            configure={history.state?.configure}
            jobs={jobs.filter(job => job.mine !== false || (job.media.kind === "movie" && job.media.id === titleId))}
            session={session}
            close={() =>
              history.state?.fromLibrary ? history.back() : go("discover")
            }
            drafts={saved}
            saved={(draft) =>
              setDrafts((current) => [
                draft,
                ...current.filter((d) => d.id !== draft.id),
              ])
            }
            submitted={(job) => {
              setDrafts((current) =>
                current.filter(
                  (d) =>
                    d.media.id !== job.media.id ||
                    d.season !== job.selection.season ||
                    d.episode !== job.selection.episode ||
                    JSON.stringify(d.picks) !==
                      JSON.stringify(job.selection.picks),
                ),
              );
              setJobs((current) => [
                job,
                ...current.filter((item) => item.id !== job.id),
              ]);
            }}
            history={() => go("requests")}
          />
        ) : requests ? (
          <History
            library={byId}
            jobs={jobs}
            session={session}
            drafts={saved}
            removed={(id) =>
              setDrafts((current) => current.filter((draft) => draft.id !== id))
            }
            discover={() => go("discover")}
            open={open}
          />
        ) : error ? (
          <Callout.Root variant="muted" severity="error" announcement="urgent">
            {error}
            <Callout.Action onClick={() => setRetry(retry + 1)}>
              Retry
            </Callout.Action>
          </Callout.Root>
        ) : loading ? (
          <Loading library />
        ) : searching ? (
          <SearchResults
            key={query}
            demo={demo}
            library={titles}
            query={query}
            close={() => setSearch("")}
            {...common}
          />
        ) : page === "calendar" ? (
          <ReleaseCalendar items={titles} open={open}/>
        ) : list ? (
          <Collection
            key={list}
            heading={heading}
            items={lists[list]}
            defaultSort={demo ? "Default order" : "Recently added"}
            options={options[list]}
            update={next => setOptions(current => ({ ...current, [list]: next }))}
            {...common}
          />
        ) : titles.length ? (
          <>
            {spotlight.length > 0 && (
              <Spotlight
                items={spotlight}
                {...common}
                autoplay={autoplay}
                stopAutoplay={() => setAutoplay(false)}
              />
            )}
            <Shelf
              title={headings.trending}
              icon={<TrendingUp />}
              items={lists.trending}
              onView={() => go("trending")}
              {...common}
            />
            <Shelf
              title={headings.recent}
              icon={<Clock3 />}
              items={lists.recent}
              onView={() => go("recent")}
              {...common}
            />
            <Shelf
              title="Movies"
              icon={<Film />}
              items={lists.movies}
              onView={() => go("movies")}
              {...common}
            />
            <Shelf
              title="TV Shows"
              icon={<Tv />}
              items={lists.shows}
              onView={() => go("shows")}
              {...common}
            />
          </>
        ) : (
          <div className="empty">
            <Search size={32} />
            <h2>Find a movie or show</h2>
            {drafting
              ? "No movies or shows are shared with this account."
              : "Search above to make your first request."}
          </div>
        )}
      </main>
      <footer className="wrap">
        {demo
          ? "Demo catalog · Simulated requests"
          : "NAStastic · Plex library"}
        {demo ? (
          <Link
            href="https://www.themoviedb.org/"
            target="_blank"
            rel="noreferrer"
          >
            Demo artwork from TMDB
          </Link>
        ) : (
          <span>
            Metadata from{" "}
            <Link href="https://thetvdb.com/" target="_blank" rel="noreferrer">
              TheTVDB
            </Link>{" "}
            and{" "}
            <Link
              href="https://www.themoviedb.org/"
              target="_blank"
              rel="noreferrer"
            >
              TMDB
            </Link>
          </span>
        )}
      </footer>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <Theme appearance="dark" radius="lg" primary="#ffae0b">
    <App />
  </Theme>,
);
