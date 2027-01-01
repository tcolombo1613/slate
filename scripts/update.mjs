// Slate updater. Runs on GitHub Actions every few hours. No dependencies (Node 20+).
// 1) Google News RSS: finds recent headlines about each film.
// 2) TMDB (optional, needs TMDB_KEY): release dates by type (festival, theatrical, digital) and trailers.
// It writes data/news.json, which the website reads.
import fs from "node:fs";

const TMDB_KEY = process.env.TMDB_KEY || "";
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const films = [...readJson("films.json", []), ...readJson("data/added.json", [])];
const OUT = "data/news.json", MAP = "data/tmdb-map.json";
const read = (p, d) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const prev = read(OUT, { generatedAt: null, news: {}, films: {} });
const tmap = read(MAP, {});
const today = new Date().toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function fetchRetry(url, opts = {}, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(20000) });
      if (r.ok || (r.status < 500 && r.status !== 429)) return r;
      last = new Error("HTTP " + r.status);
    } catch (e) { last = e; }
    await sleep(2500 * (i + 1));
  }
  throw last;
}
const UA = { "User-Agent": "Mozilla/5.0 (compatible; SlateBot/1.0)" };

// Titles that are too generic to match on the title alone need an actor/director name too.
const OVERRIDES = {
  "sinkhole": { names: ["Jordan Peele", "Issa Rae", "Leyna Krow"], needPerson: true },
  "bunny": { names: ["Mona Awad", "Bad Robot"], needPerson: true },
  "american-psycho": { names: ["Luca Guadagnino", "Austin Butler", "Scott Z. Burns", "Lionsgate"] },
  "untitled-a24-vampire-movie": { mustHave: /vampire/i, query: 'vampire ("Arkasha Stevenson" OR "Hunter Schafer") A24', needPerson: true },
  "untitled-texas-chainsaw-massacre": { mustHave: /chain ?saw/i, query: '"Texas Chainsaw Massacre" "Curry Barker"', needPerson: true },
  "survive-the-game": { needPerson: true },
  "wrong-number": { needPerson: true },
  "hotel-hotel-hotel-hotel": { needPerson: false },
};

const decode = s => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();
const has = (h, phrase) => (" " + h + " ").includes(" " + phrase + " ");
const norm = s => s.toLowerCase().replace(/[\u2019']/g, "'").replace(/[^a-z0-9']+/g, " ").trim();

export function people(f) {
  if (OVERRIDES[f.id]?.names) return OVERRIDES[f.id].names;
  const bad = /none|not announced|tba|unconfirmed/i;
  const names = [];
  for (const d of f.dir.split(/&| and /)) names.push(d.split(" (")[0].trim());
  for (const c of f.cast) names.push(c.split(" (")[0].trim());
  return [...new Set(names)].filter(n => n && !bad.test(n) && (n.includes(" ") || n.length >= 5));
}
const DISTINCT = new Set(["sweatbox"]); // rare words, safe to match on title alone
const isGeneric = f => (OVERRIDES[f.id]?.needPerson ?? (f.title.split(/\s+/).length <= 2 && !DISTINCT.has(f.id)));

export function buildQuery(f) {
  const o = OVERRIDES[f.id] || {};
  if (o.query) return o.query + " when:90d";
  const t = '"' + f.title.replace(/"/g, "") + '"';
  const ps = people(f).slice(0, 3).map(p => '"' + p + '"');
  return t + (isGeneric(f) && ps.length ? " (" + ps.join(" OR ") + ")" : " (film OR movie)") + " when:90d";
}

const NOISE = /\b(book review|novel review|audiobook|paperback|giveaway|firearm|shotgun|rifle|stock for|coupon|horoscope|birthdays?|obituary|dies aged|bugs bunny|looney tunes|space jam|out of control|sinkholes? (opens|swallow|threat|damage)|mansion|real estate|(most|so|very|world|ever) famous|(changed|changing|redefin\w+) the face of horror)\b/i;
// Ordinary-word titles also need a film word in the headline, so everyday news does not match.
const BAD_SOURCE = /(^https?:|\.co\.id|\.id$|peradaban|demokratis|limapagi|cwibc|karlobag|facebook|25yearslater|howl\.link|newsbreak)/i;
export const okSource = s => !BAD_SOURCE.test(s || "");
const STRICT = new Set(["sinkhole", "famous", "control", "bunny", "art", "violet", "dragon", "hyena", "rapture", "polaris", "sacrifice", "enemies", "brides", "cupid", "fonda", "peaches", "palette", "seeker", "replacer", "peaked", "cavendish"]);
const CTX = /\b(film|movie|cast|casting|trailer|teaser|release|premiere|director|directs|directed|directing|star|stars|starring|screenplay|studio|hollywood|series|festival|oscar|netflix|a24|neon|sundance|production|filming|shoot|sequel|remake|adaptation|role|lead|joins|boards|poster|first look|thriller|horror|comedy|drama|biopic|actor|actress|producer|lionsgate|universal|paramount|disney|sony|reveals?|review|reviews|teases?|confirms?|announces?|reunites?|attached|opposite|signs)\b/i;
export function relevant(f, headline) {
  if (NOISE.test(headline)) return false;
  if (OVERRIDES[f.id]?.mustHave && !OVERRIDES[f.id].mustHave.test(headline)) return false;
  const h = norm(headline), o = OVERRIDES[f.id] || {};
  const personHit = people(f).some(p => has(h, norm(p)));
  if (o.query) return personHit;
  if (!has(h, norm(f.title))) return false;      // the film's title must appear
  if (STRICT.has(f.id)) return personHit && CTX.test(headline);
  return isGeneric(f) && people(f).length ? personHit : true;            // short/common titles also need a cast or director name
}

export function classify(h) {
  const s = h.toLowerCase();
  if (/trailer|teaser|footage|\bclip\b/.test(s)) return "trailer";
  if (/release date|premiere|sets? .*(release|date)|dated|hits theaters|to open/.test(s)) return "release";
  if (/\bcast\b|casting|joins|join the|to star|stars? in|set to lead|boards|replaces/.test(s)) return "cast";
  if (/filming|shoot|wraps|production|greenlit|acquires|rights|post-production|begins/.test(s)) return "production";
  return "buzz";
}

export function parseRss(xml) {
  const items = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const b = m[1], get = t => { const x = b.match(new RegExp("<" + t + "[^>]*>([\\s\\S]*?)</" + t + ">")); return x ? decode(x[1]) : ""; };
    let title = get("title"), source = get("source");
    const i = title.lastIndexOf(" - ");
    if (i > 0) { if (!source) source = title.slice(i + 3); title = title.slice(0, i); }
    const dt = new Date(get("pubDate"));
    items.push({ h: title, s: source || "News", u: get("link"), d: isNaN(dt) ? today : dt.toISOString().slice(0, 10) });
  }
  return items;
}

async function filmNews(f) {
  const url = "https://news.google.com/rss/search?q=" + encodeURIComponent(buildQuery(f)) + "&hl=en-US&gl=US&ceid=US:en";
  const r = await fetchRetry(url, { headers: UA });
  if (!r.ok) throw new Error("Google News " + r.status);
  return parseRss(await r.text())
    .filter(x => x.u.startsWith("https://") && okSource(x.s) && relevant(f, x.h))
    .slice(0, 8)
    .map(x => ({ d: x.d, t: classify(x.h), h: x.h, p: "Auto-detected from Google News.", s: x.s, u: x.u }));
}

async function tmdb(path, params = {}) {
  const u = new URL("https://api.themoviedb.org/3" + path);
  u.searchParams.set("api_key", TMDB_KEY);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetchRetry(u, { headers: UA });
  if (!r.ok) throw new Error("TMDB " + r.status);
  return r.json();
}

async function findTmdb(f) {
  const first = norm(f.dir.split(/&| and /)[0].split(" (")[0]);
  if (!first || first === "tba") return null;
  const res = await tmdb("/search/movie", { query: f.title, include_adult: "false" });
  for (const c of (res.results || []).slice(0, 6)) {
    if (c.release_date && c.release_date < "2022-01-01") continue;
    const cr = await tmdb("/movie/" + c.id + "/credits");
    const dirs = (cr.crew || []).filter(x => x.job === "Director").map(x => norm(x.name));
    if (dirs.some(n => n === first || n.includes(first) || first.includes(n))) return c.id;
  }
  return null;
}

export function parseReleases(rd) {
  const ok = [];
  for (const c of rd?.results || []) for (const r of c.release_dates || [])
    if (r.release_date) ok.push({ cc: c.iso_3166_1, type: r.type, date: r.release_date.slice(0, 10), note: (r.note || "").trim() });
  const byDate = (a, b) => (b.cc === "US") - (a.cc === "US") || a.date.localeCompare(b.date);
  const seen = new Set(), premieres = [];
  for (const x of ok.filter(x => x.type === 1).sort((a, b) => a.date.localeCompare(b.date))) {
    const k = x.date + x.note; if (seen.has(k)) continue; seen.add(k);
    premieres.push({ date: x.date, note: x.note, country: x.cc });
  }
  const wide = ok.filter(x => x.type === 3).sort(byDate), ltd = ok.filter(x => x.type === 2).sort(byDate), dig = ok.filter(x => x.type === 4).sort(byDate);
  const th = wide[0] ? { date: wide[0].date, country: wide[0].cc, kind: "wide" } : ltd[0] ? { date: ltd[0].date, country: ltd[0].cc, kind: "limited" } : null;
  return { premieres: premieres.slice(0, 6), theatrical: th, digital: dig[0] ? { date: dig[0].date, country: dig[0].cc } : null };
}

async function filmExtras(f, id) {
  const d = await tmdb("/movie/" + id, { append_to_response: "videos,release_dates" });
  const vids = (d.videos?.results || []).filter(v => v.site === "YouTube" && ["Trailer", "Teaser"].includes(v.type));
  vids.sort((a, b) => (b.type === "Trailer") - (a.type === "Trailer") || (b.published_at || "").localeCompare(a.published_at || ""));
  return {
    tmdbId: id, genres: (d.genres || []).map(g => g.name), releaseDate: d.release_date || null, releases: parseReleases(d.release_dates), status: d.status || null,
    trailerUrl: vids[0] ? "https://www.youtube.com/watch?v=" + vids[0].key : null,
    tmdbUrl: "https://www.themoviedb.org/movie/" + id,
  };
}

// A film counts as released once its theatrical or streaming date has passed. We stop collecting news for it then.
const isReleased = ex => [ex?.releases?.theatrical?.date, ex?.releases?.digital?.date].some(d => d && d <= today);

async function main() {
  const out = { generatedAt: new Date().toISOString(), news: {}, films: { ...(prev.films || {}) } };
  let newsErr = 0, newCount = 0;
  for (const f of films) {
    const old = (prev.news?.[f.id] || []).filter(n => n.s === "TMDB" || (okSource(n.s) && relevant(f, n.h))); // re-check old items too
    const released = isReleased(prev.films?.[f.id]);
    let fresh = [];
    if (!released) { try { fresh = await filmNews(f); } catch (e) { newsErr++; console.log("news fail", f.id, e.message); } }
    const seen = new Set(), merged = [];
    for (const n of [...fresh, ...old]) {
      const key = norm(n.h).slice(0, 80);
      if (seen.has(n.u) || seen.has(key)) continue;
      seen.add(n.u); seen.add(key); merged.push(n);
    }
    newCount += merged.filter(n => !old.some(o => o.u === n.u)).length;
    out.news[f.id] = released ? old : merged.sort((a, b) => b.d.localeCompare(a.d)).slice(0, 15);

    if (TMDB_KEY) {
      try {
        if (f.tmdbId && !tmap[f.id]?.tmdbId) tmap[f.id] = { tmdbId: f.tmdbId, tried: today };
        let id = tmap[f.id]?.tmdbId ?? null;
        const tried = tmap[f.id]?.tried;
        if (!id && (!tried || (Date.parse(today) - Date.parse(tried)) / 864e5 >= 7)) {
          id = await findTmdb(f);
          tmap[f.id] = { tmdbId: id, tried: today };
        }
        if (id) {
          const ex = await filmExtras(f, id), before = prev.films?.[f.id] || {};
          out.films[f.id] = ex;
          if (!released && ex.trailerUrl && ex.trailerUrl !== before.trailerUrl)
            out.news[f.id].unshift({ d: today, t: "trailer", h: "A trailer or teaser is listed for " + f.title, p: "TMDB lists a new video.", s: "TMDB", u: ex.trailerUrl });
          if (!released && ex.releaseDate && ex.releaseDate !== before.releaseDate && ex.releaseDate > today)
            out.news[f.id].unshift({ d: today, t: "release", h: "Release date listed: " + ex.releaseDate, p: "TMDB shows a release date for " + f.title + ".", s: "TMDB", u: ex.tmdbUrl });
        }
      } catch (e) { console.log("tmdb fail", f.id, e.message); }
    }
    if (!released) await sleep(900);
  }
  out.newsErrors = newsErr;
  fs.writeFileSync(OUT, JSON.stringify(out));
  fs.writeFileSync(MAP, JSON.stringify(tmap));
  console.log(`Done. ${films.length} films, ${newCount} new items, ${newsErr} news errors, TMDB ${TMDB_KEY ? "on" : "off"}.`);
}
if (import.meta.url === "file://" + process.argv[1]) await main();
