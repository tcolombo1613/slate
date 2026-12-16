# Slate
Tracks upcoming films. `index.html` is the site. `scripts/update.mjs` runs on a schedule (see `.github/workflows/update.yml`) and refreshes `data/news.json`.
Needs one optional secret, `TMDB_KEY`, for release dates and trailers.
