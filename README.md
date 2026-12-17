# dwc

Tick off London Beer Passport 2027 taprooms. Static site in `public/`, served by a Cloudflare Worker.

- Edit `data/taprooms.csv`, then run `python scripts/build_data.py`.
- Maps are built from OpenStreetMap by the "Build maps" GitHub Action (`scripts/build_maps.py`).
- `public/others.html` lists pubs that are not in the passport, on a zoomable central London map.
- Ticks and ratings are saved in the browser and, with the passphrase, shared through a Durable Object (`src/worker.js`).
- The passphrase is a Worker secret called `PASSPHRASE`, set in the Cloudflare dashboard. Never commit it.
- Local preview: put `PASSPHRASE=anything` in `.dev.vars`, then `npx wrangler dev`.
