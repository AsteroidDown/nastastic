// Accept the same exact-series lookup syntax as Sonarr.
export function tvdbSeries(query: string): string | undefined {
  const id = /^tvdb:\s*([1-9]\d{0,9})$/i.exec(query.trim())?.[1];
  return id ? "show:" + id : undefined;
}
