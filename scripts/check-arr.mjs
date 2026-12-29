// Run from the website root with node scripts/check-arr.mjs. No media changes.
import "dotenv/config";

async function check(name) {
  const prefix = name.toUpperCase();
  const env = suffix => process.env[prefix + "_" + suffix]?.trim();
  const key = env("API_KEY");
  if (!env("URL") || !key || key === "replace-me") {
    throw Error("Set " + prefix + "_URL and " + prefix + "_API_KEY in .env.");
  }
  if (!URL.canParse(env("URL"))) throw Error("Invalid service URL.");
  const base = new URL(env("URL"));
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash)
    throw Error("Use an HTTP(S) base URL without credentials, query or fragment.");
  async function read(path) {
    const response = await fetch(base.href.replace(/\/$/,"") + "/api/v3/" + path, {
      redirect:"error", signal:AbortSignal.timeout(10000), headers:{"X-Api-Key":key, Accept:"application/json"}
    }).catch(()=>{throw Error("Connection failed. Check address, port, TLS and network access.");});
    if (!response.ok) throw Error(path + " returned HTTP " + response.status);
    return response.json().catch(()=>{throw Error("Expected JSON. Check the URL base and authentication.");});
  }
  const status = await read("system/status");
  if (status.appName !== name) throw Error("Unexpected service. Check the URL.");
  const [roots, profiles] = await Promise.all([read("rootfolder"),read("qualityprofile")]);
  const paths = roots.filter(root=>root.accessible!==false).map(root=>root.path);
  const names = profiles.map(profile=>profile.name);
  console.log(name, status.version, "accessible root folders", paths, "quality profiles", names);
  if (!paths.includes(env("ROOT_FOLDER"))) throw Error("Choose an accessible " + prefix + "_ROOT_FOLDER.");
  const choices = (env("QUALITY_MAP") || "").split(",").map(pair=>pair.split(":").slice(1).join(":").trim()).filter(Boolean);
  for (const choice of [env("DEFAULT_QUALITY") || "HD 1080p", ...choices]) {
    if (!names.some(n=>n.toLowerCase()===choice.toLowerCase())) throw Error("Check " + prefix + "_DEFAULT_QUALITY and quality map.");
  }
  console.log(name, "configuration verified.");
}
for (const name of ["Sonarr","Radarr"]) {
  try { await check(name); }
  catch (error) { console.error(name, error.message); process.exitCode=1; }
}
