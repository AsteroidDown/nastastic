export type Kind = "movie" | "show";

export type EpisodeDates = Record<string, { earliest: string; latest: string }>;

export type Media = {
  id: string; // e.g. movie:123 or show:123
  kind: Kind;
  title: string;
  year: number;
  releaseDate?: string;
  overview?: string;
  poster?: string;
  backdrop?: string;
  genres?: string[];
  runtime?: number;
  rating?: number;
  seasons?: number[];
  plexKey?: string; // Plex ratingKey visible to the current user
  plexUrl?: string;
  seasonCount?: number;
  episodeCount?: number;
  inLibrary?: boolean; // known to Radarr or Sonarr, not necessarily playable
};

export type Selection = {
  id: string;
  quality: string;
  season?: number | "full";
  episode?: number;
  picks?: [number, number][];
};

export type Outcome = {
  status: "already_exists" | "search_failed" | "partial" | "unreleased" | "found" | "manual_options" | "not_found";
  message: string;
};

export type Transfer = {
  stage: "queued" | "downloading" | "importing" | "awaiting_plex" | "import_failed" | "download_failed" | "paused" | "unavailable";
  message: string;
  percent?: number;
  etaSeconds?: number;
  bytesPerSecond?: number;
};

export type Catalog = {
  transfers?(entries: {job: Job; expected?: [number, number, number?][]}[]): Promise<Map<string, Transfer>>;
  qualities: Record<Kind, string[]>; // default first
  search(query: string): Promise<Media[]>;
  discover?(query: string, kind?: Kind): Promise<SearchResponse>;
  resolve(id: string): Promise<Media | undefined>;
  request(selection: Selection, allowed?: number[]): Promise<Outcome>;
};

export type DemoCatalog = Catalog & { browse(): Promise<Media[]> };

export type Job = {
  id: string;
  media: Media;
  selection: Selection;
  createdAt: string;
  source?: "discord";
  mine?: boolean;
  requester?: string;
  completedAt?: string;
  transfer?: Transfer;
  availability?: { ready:number; total:number };
  status: "searching" | "complete" | "interrupted" | "failed" | Outcome["status"];
  message: string;
};

export type Session = {
  setup?: boolean;
  servers?: { id: string; name: string }[];
  mode: "demo" | "plex" | "live";
  authenticated: boolean;
  name?: string;
  qualities: Catalog["qualities"];
};

export type Draft = {
  id: string;
  media: Media;
  season?: number | "full";
  episode?: number;
  picks?: [number, number][];
  createdAt: string;
};

export type SearchResponse = {
  items: Media[];
  unavailable: Kind[];
};

export type Episode = {
  image?: string;
  season: number;
  number: number;
  tvdb?: number;
  title: string;
  airDate?: string;
  overview?: string;
  url?: string;
  eligible?: boolean;
};
export type TitleInfo = { media: Media; episodes: Episode[]; incomplete?: boolean };
