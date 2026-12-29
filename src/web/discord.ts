import type { Job, Selection } from "./types.js";

export type RequestAlert = (job: Job, requester: string) => Promise<void>;

function scope({picks, season, episode}: Selection) {
  if (picks?.length) {
    const groups = new Map<number,number[]>();
    for (const [s,n] of picks) {
      if (!groups.has(s)) groups.set(s,[]);
      groups.get(s)!.push(n);
    }
    return picks.length + (picks.length === 1 ? " episode" : " episodes") + " · " +
      [...groups].map(([s,ns]) => "S"+s+" E"+ns.join(", ")).join(" · ");
  }
  if (season === "full") return "Full series";
  if (season) return "Season " + season + (episode ? " · Episode " + episode : "");
  return "Movie";
}

export function discordAlerts(raw: string | undefined, origin: string, send = fetch): RequestAlert | undefined {
  if (!raw?.trim()) return;
  if (!/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[\w.-]+$/.test(raw.trim())) {
    throw new Error("Invalid DISCORD_REQUEST_WEBHOOK_URL. Copy the Discord channel webhook URL.");
  }
  const endpoint = raw.trim() + "?wait=true";
  return async ({media,selection,createdAt}, requester) => {
    const payload = {
      allowed_mentions: {parse: []},
      embeds: [{
        author: {name: "NAStastic · New request"},
        title: (media.title + (media.year ? " ("+media.year+")" : "")).slice(0,256),
        url: origin + "/#title/" + media.id,
        color: 0xffae0b,
        fields: [
          {name:"Requested by", value:requester.replace(/[\r\n]/g," ").slice(0,128) || "Plex user", inline:true},
          {name:"Service", value:media.kind==="show" ? "Sonarr" : "Radarr", inline:true},
          {name:"Selection", value:scope(selection).slice(0,1024)}
        ],
        timestamp: createdAt
      }]
    };
    const response = await send(endpoint, {
      method:"POST", redirect:"error", signal:AbortSignal.timeout(5000),
      headers:{"Content-Type":"application/json"}, body:JSON.stringify(payload)
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error("Discord rejected the notification.");
  };
}
