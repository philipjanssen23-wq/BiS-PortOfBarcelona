# BiS – Port of Barcelona Shore Power Simulator

Group 4 project for *Business in Society* (ESADE MiBA, Term 1). The tool helps the Port of Barcelona plan cruise-berth electrification (onshore power supply, OPS): which ships can plug in, when, and how much pollution is avoided for a given number of connection points and grid capacity.

Prototype for a course project, not production software. Sample values in the dashboard are illustrative.

## Structure

```
portbcn/                Python package
  ckan.py               client for the port's open-data portal (CKAN API)
  port_data.py          port calls, timetables, ships in port, ship master data
  delays.py             delay tracking from hourly forecast snapshots
  ais.py                live ship positions (aisstream.io)
  server.py             local API + serves dashboard and map
  cli.py                command line (python -m portbcn ...)
dashboard/index.html    planning dashboard (plugs, grid capacity, schedule)
map/index.html          live map of ship positions
data/raw/               downloaded files (not committed)
data/processed/         clean tables
```

## Setup

```bash
pip install -r requirements.txt
```

## Commands

| Command | What it does | Output |
|---|---|---|
| `python -m portbcn check` | Test the connection to the portal (website, API, mirror, direct CSV links) | console |
| `python -m portbcn datasets` | List all datasets on the port's portal | console |
| `python -m portbcn types` | Ship types in the data (to tune the cruise filter) | console |
| `python -m portbcn history --years 2025 2026` | Historical arrivals + departures, cruise ships only | `data/processed/cruise_arrivals.csv`, `cruise_departures.csv` |
| `python -m portbcn timetable` | Today's calls, 7-day forecast, 7-day forecast at OPS berths | `today.csv`, `forecast_7days.csv`, `forecast_ops.csv` |
| `python -m portbcn in-port` | Ships in port today | `in_port_today.csv` |
| `python -m portbcn snapshot` | Save the current 7-day forecast (run hourly) | `data/snapshots.sqlite` |
| `python -m portbcn delays` | First vs latest published ETA/ETD per call → late / on time / early | `delays.csv` |
| `python -m portbcn ais --seconds 60` | Live positions of ships around the port | `ais_positions.csv` |
| `python -m portbcn serve` | Local API + dashboard + map | http://127.0.0.1:8000 |

With the server running: dashboard at `/`, map at `/map`, interactive API docs at `/docs`.

### API endpoints

| Endpoint | Data |
|---|---|
| `GET /api/calls/history?year=2025&kind=arrivals` | Historical port calls (`kind=departures` also works) |
| `GET /api/calls/today` | Today's arrivals and departures |
| `GET /api/timetable/7days` | Arrival forecast, next 7 days |
| `GET /api/timetable/ops` | Arrival forecast at shore-power berths |
| `GET /api/ships/in-port` | Ships in port today |
| `GET /api/delays` | Delay per call (needs snapshots) |
| `GET /api/positions` | Live AIS positions, or ships in port at their terminal (approx.) |

Add `?cruise=false` to include all ship types.

### Delays

The portal publishes **planned** times only. To measure delays, snapshot the forecast every hour and compare the first published time of each call with the latest one:

```bash
# macOS/Linux: crontab -e
0 * * * * cd ~/Documents/GitHub/BiS-PortOfBarcelona && python3 -m portbcn snapshot
```

### Live map (AIS)

1. Create a free key at https://aisstream.io (sign in with GitHub → API Keys).
2. Create a file `.env` in the repo root with one line: `AISSTREAM_API_KEY=your_key` (it is git-ignored; never commit the key). `export AISSTREAM_API_KEY=...` also works.
3. `python -m portbcn serve` → open http://127.0.0.1:8000/map

Without a key, the map places today's ships at the approximate position of their terminal. Never commit the key.

## Data sources

| Data | Source |
|---|---|
| Port calls, timetables, ships in port | [Port of Barcelona open data](https://opendata.portdebarcelona.cat) – CKAN API, CC BY-SA 4.0 |
| Live ship positions | [aisstream.io](https://aisstream.io) (free, beta, best-effort) |
| Fuel and CO₂ per ship | [EU THETIS-MRV](https://mrv.emsa.europa.eu/#public/emission-report) |
| Hourly weather | [Open-Meteo](https://open-meteo.com/en/docs/historical-weather-api) |
| Emission factors | IMO Fourth GHG Study 2020 |

## Model assumptions (v0)

- Power demand at berth ≈ 0.045 kW per GT at 20 °C, +2.5 % per °C above 20 °C
- On-fuel factors: 0.69 t CO₂/MWh, 10 kg NOx/MWh; grid: 0.10 t CO₂/MWh
- Plug-ready = built 2017 or later unless confirmed otherwise
- A ship is connected if it stays ≥ 2 h, a connection point is free for its whole window and total load stays under the grid limit

## Team (tool workstream)

- **Philip** – data pipeline, scenario model, dashboard
- **Soeren** – data sourcing, terminal & ship tables, assumptions, sensitivity, limitations

Deadline: 4 December 2026, 20:00.


## If the portal API times out
The client retries 3 times, then tries the portal's mirror (`opendatapre`), then downloads the CSV files directly (arrivals 2024–2026, 7-day forecast, ships in port, today's arrivals, ship register). Run `python -m portbcn check` to see which route works.

## Live traffic map
`python -m portbcn serve` → http://127.0.0.1:8000/map. With an AIS key, the server keeps listening in the background
(area ≈ 25 nm around Barcelona) and sorts every ship into **arriving** (with distance and ETA), **leaving**, **at anchor**
(waiting outside), **moving in port**, **in port** and **passing**. Filters: status chips, "passenger ships only".
API: `/api/positions?status=arriving,leaving&passenger=true`, `/api/traffic` (counts + next arrivals).
The port area and harbour reference point in `config.py` are approximate.

## Hosted version (Vercel + Supabase, free tiers)
```
Port of Barcelona open data ──┐                       ┌──> web/ (static site on Vercel)
                              ├─> Supabase edge functions ─> Postgres ─┤      live map · timetable · simulator
aisstream.io (live AIS) ──────┘   (pg_cron schedules)                  └──> read-only via publishable key
```
- **Database:** Supabase project `bis-port-barcelona` (EU, Paris). Schema in `supabase/schema.sql`.
- **`supabase/functions/ais-sync`:** every 2 min, listens to AIS for ~105 s, classifies ships, updates `ships_live`.
  Needs the secret `AISSTREAM_API_KEY` (Supabase dashboard → Edge Functions → Secrets).
- **`supabase/functions/port-sync`:** hourly: 7-day forecast (+ snapshot for delays), ships in port, today's arrivals.
  Nightly: this year's arrivals and departures. Backfill one year: POST `{"history":"2025","kinds":"departures","live":false}`.
- **`web/`:** plain HTML, no build step. `config.js` holds the Supabase URL and the *publishable* key (safe to publish;
  row-level security allows read-only access). Deploy on Vercel with **Root Directory = `web`**.
- Monitoring: table `sync_runs` (one row per sync, with message).
- Free-tier caveat: Supabase may pause free projects after a period of inactivity; restore it from the dashboard.

## Simulator data (hosted)
- **Cruise calls:** Port of Barcelona open data, any day since 2024. Presets: busiest 2025 day, a typical day, a low season day.
- **Weather:** hourly temperature at the port, Open-Meteo archive (table `weather_hourly`).
- **Grid:** daily CO2 intensity of the Spanish peninsular grid and hourly spot prices, Red Electrica REData (`grid_daily`, `price_hourly`).
- **Ships:** `ships_ref` (GT, year built, shore power equipped). Filled from the port ship register when the portal is online.
  The team can add confirmed equipped ships by hand in the Supabase table editor: set `ops_ready = true` and `source`.
  Without a GT value, GT is estimated from length: GT = 0.00251 x L^3.1 (fit on 20 cruise ships, median error about 12%).
- **Scenario panel:** year 2028 (4 connection points: D, E, G, H) or 2030 (5 points: C, D, E, G, H), our assumption
  based on the Moll Adossat plan (7 cruise terminals reduced to 5) and to confirm with the port. Adjustable: which terminals
  have a point, own terminal only or any terminal (central converter), grid capacity, share of ships equipped,
  connect and disconnect time, priority rule, fuel cost and grid fees. Ships that used terminals that no longer exist
  (A, B, old C, Moll de Barcelona) are moved to a terminal with a free point. Pick any day since 2024 to replay its traffic.
