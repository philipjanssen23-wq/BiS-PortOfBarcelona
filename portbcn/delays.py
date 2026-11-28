"""Track delays by snapshotting the port's 7-day forecast over time.

The portal publishes planned times, not actual ones. Saving the forecast every hour
and comparing the first published ETA/ETD of each call with the latest one shows how
late (or early) each ship is running.
Run `python -m portbcn snapshot` regularly (e.g. hourly via cron), then `python -m portbcn delays`.
"""
import sqlite3
from datetime import datetime, timezone

import pandas as pd

from . import port_data
from .config import SNAPSHOT_DB

COLS = ["call_id", "ship", "imo", "mmsi", "ship_type", "terminal", "berth", "eta_utc", "etd_utc"]


def snapshot():
    df = port_data.forecast_7days()
    df = df[[c for c in COLS if c in df.columns]].copy()
    df["snapshot_utc"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    for c in ("eta_utc", "etd_utc"):
        if c in df.columns:
            df[c] = df[c].astype(str)
    SNAPSHOT_DB.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(SNAPSHOT_DB) as con:
        df.to_sql("forecast_snapshots", con, if_exists="append", index=False)
    return len(df)


def delays(cruise_only=True):
    """Per call: first vs latest published ETA/ETD and the difference in minutes."""
    with sqlite3.connect(SNAPSHOT_DB) as con:
        s = pd.read_sql("SELECT * FROM forecast_snapshots", con)
    if s.empty:
        return s
    if cruise_only:
        s = port_data.cruise_only(s)
    for c in ("eta_utc", "etd_utc", "snapshot_utc"):
        s[c] = pd.to_datetime(s[c], errors="coerce", utc=True)
    s = s.sort_values("snapshot_utc")
    g = s.groupby("call_id")
    out = g.agg(ship=("ship", "last"), terminal=("terminal", "last"),
                eta_first=("eta_utc", "first"), eta_latest=("eta_utc", "last"),
                etd_first=("etd_utc", "first"), etd_latest=("etd_utc", "last"),
                snapshots=("snapshot_utc", "count")).reset_index()
    out["arrival_delay_min"] = (out["eta_latest"] - out["eta_first"]).dt.total_seconds() / 60
    out["departure_delay_min"] = (out["etd_latest"] - out["etd_first"]).dt.total_seconds() / 60
    out["status"] = out["arrival_delay_min"].apply(
        lambda m: "late" if m > 15 else ("early" if m < -15 else "on time"))
    return out.sort_values("eta_latest")
