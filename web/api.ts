import type { Episode, EpisodeDates, TitleInfo, Draft, Job, Kind, Media, SearchResponse, Selection, Session } from "../src/web/types";

async function api<T>(path: string, data?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/' + path, {
    signal,
    ...(data && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
  });
  if (response.status === 401 && path !== 'session' && !path.startsWith('plex/')) {
    window.location.reload();
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'Please try again.');
  return result;
}

export const session = () => api<Session>('session');
export const startPlex = () => api<{ url: string }>('plex/start', {});
export const finishPlex = () => api<Session>('plex/finish', {});
export const selectServer = (id: string) => api<Session>('plex/select', { id });
export const logout = () => api<Session>('logout', {});
export const jobs = (shared = false) => api<Job[]>(shared ? 'requests?scope=all' : 'requests');
export const request = (selection: Selection) => api<Job>('requests', selection);
export const titles = (query: string, signal?: AbortSignal) =>
  api<Media[]>(query ? 'search?q=' + encodeURIComponent(query) : 'browse', undefined, signal);

export const discover = (query: string, signal?: AbortSignal, kind?: Kind) =>
  api<SearchResponse>("discover?q=" + encodeURIComponent(query) + (kind ? "&kind=" + kind : ""), undefined, signal);
export const drafts = () => api<Draft[]>("drafts");
export const saveDraft = (selection: Omit<Selection, "quality">) => api<Draft>("drafts", selection);
export const removeDraft = (id: string) => api<{ok: boolean}>("drafts/remove", { id });
export const title = (id: string) => api<TitleInfo>("title?id=" + encodeURIComponent(id));

export const episodeDates = () => api<EpisodeDates>("episode-dates");

export const schedule = (id:string, signal:AbortSignal) =>
  api<Episode[]>("calendar?id="+encodeURIComponent(id), undefined, signal);
