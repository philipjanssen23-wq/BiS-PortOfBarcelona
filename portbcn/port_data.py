"""High-level access to Port of Barcelona datasets: port calls, timetables, ships in port."""
import pandas as pd

from . import ckan
from .config import CRUISE_PATTERN, DATASETS, DIRECT_URLS, PROCESSED, RAW, SEARCH_DATASETS

# Map the portal's column names to clean English names (only those present are renamed)
RENAME = {
    "ESCALANUM": "call_id", "NUMESCALA": "call_id",
    "VAIXELLNOM": "ship", "NOMVAIXELL": "ship",
    "IMO": "imo", "NUMLLOYDS": "imo", "MMSI": "mmsi", "CALLSIGN": "callsign",
    "VAIXELLTIPUS": "ship_type", "TIPUSVAIXELLLLOYDS": "ship_type",
    "VAIXELLBANDERANOM": "flag", "CONSIGNATARI": "agent",
    "TERMINALCODI": "terminal", "TERMINALNOM": "terminal_name", "MOLLCODI": "berth",
    "PORTORIGENCODI": "from_port", "PORTDESTICODI": "to_port", "PORTDESTINOM": "to_port_name",
    "ETAUTC": "eta_utc", "ETDUTC": "etd_utc", "ETA": "eta_local", "ETD": "etd_local",
    "ESTOPERATIUID": "status", "CALAT_METRES": "draught_m", "MANEGA_METRES": "beam_m",
    "ESLORA_METRES": "length_m", "ESLORA": "length_m", "NAVIERA": "operator",
    "PORTORIGENNOM": "from_port_name", "ESCALAESTAT": "call_status",
    "VAICODIMO": "imo", "CODALINEACIO": "berth", "USUNOMRAOSOCIAL": "agent",
}


def _clean(df):
    df = df.rename(columns={k: v for k, v in RENAME.items() if k in df.columns})
    df = df.loc[:, ~df.columns.duplicated()]
    for c in ("eta_utc", "etd_utc"):
        if c in df.columns:
            df[c] = pd.to_datetime(df[c], errors="coerce", utc=True)
    for c in ("eta_local", "etd_local"):
        if c in df.columns:
            df[c] = pd.to_datetime(df[c], errors="coerce")
    start = df["eta_utc"] if "eta_utc" in df else df.get("eta_local")
    end = df["etd_utc"] if "etd_utc" in df else df.get("etd_local")
    if start is not None and end is not None:
        df["hours_at_berth"] = (end - start).dt.total_seconds() / 3600
    return df


def _latest_csv(key):
    """Newest CSV of a dataset: via the API, or via the direct link if the API fails."""
    slug = DATASETS[key]
    try:
        res = [r for r in ckan.resources(slug) if r["format"] == "CSV" or (r["url"] or "").endswith(".csv")]
        if not res:
            raise RuntimeError(f"No CSV resource in dataset {slug}")
        url = res[0]["url"]
    except Exception as e:
        if key not in DIRECT_URLS:
            raise
        print(f"  API unavailable ({e}); using direct link for {key}")
        url = DIRECT_URLS[key]
    return _clean(ckan.read_csv_url(url))


def cruise_only(df):
    if "ship_type" not in df.columns:
        return df
    return df[df["ship_type"].astype(str).str.upper().str.contains(CRUISE_PATTERN, regex=True, na=False)]


# ---------- historical port calls ----------
def historical_calls(kind="arrivals", years=(2023, 2024, 2025, 2026), save=True):
    """Yearly port-call files ('arrivals' or 'departures') -> one DataFrame."""
    slug = DATASETS[kind]
    try:
        by_year = {r["year"]: r for r in ckan.resources(slug) if r["year"]}
    except Exception as e:
        direct = DIRECT_URLS.get(kind, {})
        if not direct:
            raise
        print(f"  API unavailable ({e}); using direct links for {kind}")
        by_year = {y: {"url": u} for y, u in direct.items()}
    frames = []
    for y in years:
        if y not in by_year:
            print(f"  {kind} {y}: not on portal")
            continue
        df = ckan.read_csv_url(by_year[y]["url"])
        if save:
            RAW.mkdir(parents=True, exist_ok=True)
            df.to_csv(RAW / f"{kind}_{y}.csv", index=False)
        df["year"] = y
        frames.append(df)
        print(f"  {kind} {y}: {len(df):,} rows")
    return _clean(pd.concat(frames, ignore_index=True)) if frames else pd.DataFrame()


# ---------- timetables (live, refreshed by the port) ----------
def forecast_7days():
    """Arrival forecast for the next 7 days (all ships)."""
    return _latest_csv("forecast_7d")


def forecast_ops():
    """Arrival forecast for the next 7 days at berths with shore power (OPS)."""
    return _latest_csv("forecast_ops")


def today():
    """Arrivals and departures scheduled for today (all files of that dataset combined)."""
    try:
        hits = ckan.search_datasets(SEARCH_DATASETS["today"], rows=5)
    except Exception as e:
        print(f"  API unavailable ({e}); using direct link for today's arrivals")
        df = _clean(ckan.read_csv_url(DIRECT_URLS["today_arrivals"]))
        df["source"] = "arrivals today"
        return df
    if not hits:
        raise RuntimeError("Dataset for today's arrivals/departures not found")
    frames = []
    for r in ckan.resources(hits[0][0]):
        if (r["url"] or "").lower().endswith(".csv"):
            df = _clean(ckan.read_csv_url(r["url"]))
            df["source"] = r["name"]
            frames.append(df)
    return pd.concat(frames, ignore_index=True) if frames else pd.DataFrame()


def ships_in_port():
    """Ships docking or docked in the port today."""
    return _latest_csv("in_port")


def cruise_ferry_today():
    """Today's cruise and ferry passenger-terminal list."""
    return _latest_csv("cruise_ferry")


def ship_master():
    """Ship master data (name, IMO, type, size) for every ship that has called."""
    return _latest_csv("ships")


def save(df, name):
    PROCESSED.mkdir(parents=True, exist_ok=True)
    path = PROCESSED / f"{name}.csv"
    df.to_csv(path, index=False)
    return path
