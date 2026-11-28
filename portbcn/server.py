"""Local API + web pages.

    python -m portbcn serve          -> http://127.0.0.1:8000
        /                 dashboard
        /map              live map
        /docs             interactive API documentation
"""
import os
import time
from contextlib import asynccontextmanager

import pandas as pd
from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse

from . import ais, delays, port_data
from .config import ROOT, TERMINAL_COORDS

@asynccontextmanager
async def lifespan(app):
    # With an AIS key, keep listening in the background so the map always has every ship
    if os.environ.get("AISSTREAM_API_KEY"):
        ais.TRACKER.start()
    yield


app = FastAPI(title="Port of Barcelona – shore power data API (student prototype)", lifespan=lifespan)
_cache = {}


def cached(key, fn, ttl=300):
    """Keep results for `ttl` seconds so the portal is not hit on every page refresh."""
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    val = fn()
    _cache[key] = (time.time(), val)
    return val


def records(df):
    return df.astype(object).where(pd.notna(df), None).to_dict(orient="records")


def maybe_cruise(df, cruise):
    return port_data.cruise_only(df) if cruise else df


@app.get("/api/calls/history")
def calls_history(year: int = Query(2025), kind: str = Query("arrivals", pattern="^(arrivals|departures)$"),
                  cruise: bool = True):
    df = cached(f"hist-{kind}-{year}", lambda: port_data.historical_calls(kind, [year], save=False), ttl=3600)
    return records(maybe_cruise(df, cruise))


@app.get("/api/calls/today")
def calls_today(cruise: bool = True):
    return records(maybe_cruise(cached("today", port_data.today), cruise))


@app.get("/api/timetable/7days")
def timetable_7days(cruise: bool = True):
    return records(maybe_cruise(cached("f7", port_data.forecast_7days), cruise))


@app.get("/api/timetable/ops")
def timetable_ops():
    return records(cached("fops", port_data.forecast_ops))


@app.get("/api/ships/in-port")
def ships_in_port(cruise: bool = False):
    return records(maybe_cruise(cached("inport", port_data.ships_in_port), cruise))


@app.get("/api/delays")
def get_delays():
    try:
        return records(delays.delays())
    except Exception as e:
        raise HTTPException(404, f"No snapshots yet – run `python -m portbcn snapshot` first ({e})")


@app.get("/api/positions")
def positions(status: str = Query(None, description="comma list, e.g. arriving,leaving"),
              passenger: bool = False):
    """Live AIS positions with status (in port / arriving / leaving / anchored / passing).
    Without an AIS key: ships in port today, placed at their terminal (approximate)."""
    if os.environ.get("AISSTREAM_API_KEY"):
        ais.TRACKER.start()
        rows = ais.TRACKER.snapshot()
        if status:
            keep = set(status.split(","))
            rows = [r for r in rows if r["status"] in keep]
        if passenger:
            rows = [r for r in rows if r["passenger"]]
        rows.sort(key=lambda r: (ais.ORDER.index(r["status"]), r["eta_min"] or 1e9, r["distance_nm"]))
        return {"source": "ais", "tracker": ais.TRACKER.status(), "ships": rows}
    try:
        df = cached("inport", port_data.ships_in_port)
    except Exception as e:
        raise HTTPException(503, f"Port of Barcelona portal not reachable: {e}")
    rows = []
    for r in records(df):
        t = str(r.get("terminal") or "").strip().upper()[:1]
        if t in TERMINAL_COORDS:
            lat, lon = TERMINAL_COORDS[t]
            rows.append({**r, "lat": lat, "lon": lon, "status": "in_port", "approximate": True})
    return {"source": "terminal-approx", "ships": rows}


@app.get("/api/traffic")
def traffic(passenger: bool = False):
    """Counts per status + the ships arriving next (sorted by ETA)."""
    data = positions(None, passenger)
    ships = data["ships"]
    counts = {k: sum(r["status"] == k for r in ships) for k in ais.ORDER}
    nxt = [{k: r.get(k) for k in ("name", "mmsi", "imo", "distance_nm", "sog_kn", "eta_min", "destination", "length_m")}
           for r in ships if r["status"] == "arriving"]
    return {"counts": counts, "arriving_next": nxt, "tracker": data.get("tracker")}


@app.get("/")
def dashboard():
    return FileResponse(ROOT / "dashboard" / "index.html")


@app.get("/map")
def map_page():
    return FileResponse(ROOT / "map" / "index.html")
