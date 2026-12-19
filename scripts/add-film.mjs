// Adds a film requested through a GitHub issue titled "Add: <title> [year]".
import fs from "node:fs";
const KEY = process.env.TMDB_KEY || "";
const RESULT = process.env.RESULT_PATH || "/tmp/result.json";
const raw = (process.env.ISSUE_TITLE || "").replace(/^\s*add\s*:\s*/i, "").trim();
const today = new Date().toISOString().slice(0, 10);
let ev = {}; try { ev = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH || "", "utf8")); } catch {}
const say = (ok, message) => {
  fs.writeFileSync(RESULT, JSON.stringify({ ok, message })); console.log(ok ? "ADDED" : "SKIPPED", message);
  try { // keep a log of every request, so the site can show what was and wasn't added
    const arr = JSON.parse(fs.readFileSync("data/requests.json", "utf8"));
    arr.push({ issue: ev.issue?.number ?? null, d: today, title: raw, status: ok ? "added" : "skipped", msg: message.replace(/[*`]/g, "").slice(0, 220) });
    fs.writeFileSync("data/requests.json", JSON.stringify(arr.slice(-200)));
  } catch {}
};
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


// ---- Manual entry: the request body carries the details typed on the site ----
const body = process.env.ISSUE_BODY || ev.issue?.body || "";
const issueUrl = process.env.ISSUE_URL || ev.issue?.html_url || "";
if (/^\s*Manual:\s*yes\b/im.test(body)) {
  const field = n => { const m = body.match(new RegExp("^\\s*" + n + ":[ \\t]*(.*)$", "im")); return m ? m[1].trim() : ""; };
  const clip = (t, n) => t.replace(/[<>]/g, "").slice(0, n).trim();
  const title = clip(raw, 100);
  const dir = clip(field("Director"), 100) || "TBA";
  const cast = field("Cast").split(",").map(x => clip(x, 60)).filter(Boolean).slice(0, 10);
  const status = clip(field("Status"), 60) || "In development";
  const plot = clip(field("Plot"), 400) || "No plot summary yet.";
  const genre = clip(field("Genre"), 30);
  let src = field("Source");
  if (!/^https:\/\/[^\s]+$/.test(src)) src = "";
  const added0 = readJson("data/added.json", []), base0 = readJson("films.json", []);
  const id = slug(title);
  if (!title || !id) { say(false, "I need a title to add a film manually."); process.exit(0); }
  if ([...base0, ...added0].some(f => f.id === id)) { say(false, `"${title}" is already on Slate.`); process.exit(0); }
  const film = {
    id, title, dir, genres: genre ? [genre] : [], status: "Added manually \u00b7 " + status,
    logline: plot, cast: cast.length ? cast : ["None announced yet"],
    crew: "These details were entered by hand and have not been checked. Added on " + today + (src ? ". Source: " + src : "."),
    trailer: null, release: "No release date announced yet.", manual: true,
    news: [{ d: today, t: "production", h: "Added to Slate manually", p: "News will appear here as it is found by the automatic search.", s: src ? new URL(src).hostname.replace(/^www\./, "") : "Slate", u: src || issueUrl || "https://github.com" }],
  };
  added0.push(film);
  fs.writeFileSync("data/added.json", JSON.stringify(added0));
  say(true, `Added **${title}** using the details you entered (director: ${dir}). They aren't checked against anything, and the page says so. News will start to appear over the next few hours.`);
  process.exit(0);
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
  id, tmdbId: pick.id, title: pick.title, genres: (pick.genres || []).map(g => g.name),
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
