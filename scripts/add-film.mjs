// Adds a film requested through a GitHub issue titled "Add: <title> [year]".
import fs from "node:fs";
const KEY = process.env.TMDB_KEY || "";
const RESULT = process.env.RESULT_PATH || "/tmp/result.json";
const raw = (process.env.ISSUE_TITLE || "").replace(/^\s*add\s*:\s*/i, "").trim();
const today = new Date().toISOString().slice(0, 10);
const say = (ok, message) => { fs.writeFileSync(RESULT, JSON.stringify({ ok, message })); console.log(ok ? "ADDED" : "SKIPPED", message); };
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const slug = s => s.toLowerCase().replace(/[\u2019']/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

async function tmdb(path, params = {}) {
  const u = new URL("https://api.themoviedb.org/3" + path);
  u.searchParams.set("api_key", KEY);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u, { headers: { "User-Agent": "SlateBot/1.0" } });
  if (!r.ok) throw new Error("TMDB " + r.status);
  return r.json();
}

const ym = raw.match(/\b(20[2-3]\d)\b/);
const year = ym ? ym[1] : "";
const query = raw.replace(/\(?\b20[2-3]\d\b\)?/, "").replace(/\s+/g, " ").trim();
if (!query) { say(false, "I couldn't read a film title from that request. Use the form `Add: Film Title 2027`."); process.exit(0); }
if (!KEY) { say(false, "The TMDB key isn't set up, so I can't look films up."); process.exit(0); }

let res = await tmdb("/search/movie", { query, include_adult: "false", ...(year ? { year } : {}) });
if (!(res.results || []).length && year) res = await tmdb("/search/movie", { query, include_adult: "false" }); // the year can be off by one, so retry without it
const cands = (res.results || []).slice(0, 5);
if (!cands.length) { say(false, `I couldn't find "${query}" on TMDB. Try the exact title, or add the year (for example \`Add: ${query} 2027\`).`); process.exit(0); }

let pick = null; const out = [];
for (const c of cands) {
  const d = await tmdb("/movie/" + c.id, { append_to_response: "credits" });
  if (d.status === "Released" && d.release_date && d.release_date <= today) { out.push(`${d.title} (${d.release_date.slice(0, 4)})`); continue; }
  pick = d; break;
}
if (!pick) { say(false, `The closest matches are already out: ${out.join(", ")}. Slate tracks unreleased films. If you meant a newer or different film, add the year.`); process.exit(0); }

const added = readJson("data/added.json", []), base = readJson("films.json", []);
let id = slug(pick.title) || "film-" + pick.id;
if ([...base, ...added].some(f => f.id === id || f.tmdbId === pick.id)) { say(false, `"${pick.title}" is already on Slate.`); process.exit(0); }

const dirs = (pick.credits?.crew || []).filter(x => x.job === "Director").map(x => x.name);
const cast = (pick.credits?.cast || []).slice(0, 6).map(x => x.name);
const rd = pick.release_date || "";
const film = {
  id, tmdbId: pick.id, title: pick.title,
  dir: dirs.length ? dirs.slice(0, 2).join(" & ") : "TBA",
  status: "Added by request \u00b7 " + (pick.status || "Announced") + (rd ? " \u00b7 " + rd : ""),
  logline: pick.overview || "No plot summary is available yet.",
  cast: cast.length ? cast : ["None announced yet"],
  crew: "Details come from TMDB, so they may be thin until more is announced. Added on " + today + ".",
  trailer: null,
  release: rd ? "TMDB lists " + rd + "." : "No release date announced yet.",
  news: [{ d: today, t: "production", h: "Added to Slate", p: "Details come from TMDB. News will appear here as it is found.", s: "TMDB", u: "https://www.themoviedb.org/movie/" + pick.id }],
};
added.push(film);
fs.writeFileSync("data/added.json", JSON.stringify(added));
say(true, `Added **${film.title}**${dirs.length ? " (directed by " + film.dir + ")" : ""}. It will show up on the site in a couple of minutes, and news will fill in over the next few hours. If this isn't the film you meant, close this and request it again with the year.`);
