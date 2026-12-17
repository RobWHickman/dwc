# dwc

Tick off London Beer Passport 2027 taprooms. Static site in `public/`, served by a Cloudflare Worker.

- Edit `data/taprooms.csv`, then run `python scripts/build_data.py`.
- Maps are built from OpenStreetMap by the "Build maps" GitHub Action (`scripts/build_maps.py`).
- Ticks are saved in the browser only, for now. Syncing between phones is not built yet.
- Local preview: `python -m http.server -d public`
