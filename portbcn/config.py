"""Settings for the Port of Barcelona data clients."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
RAW = DATA / "raw"
PROCESSED = DATA / "processed"
SNAPSHOT_DB = DATA / "snapshots.sqlite"

# Port of Barcelona open-data portal (CKAN)
CKAN_BASE = "https://opendata.portdebarcelona.cat/api/3/action"
CKAN_MIRROR = "https://opendatapre.portdebarcelona.cat/api/3/action"  # pre-production copy, used if the main API stalls

# Direct CSV links (bypass the API). Used automatically when the API does not answer.
_D = "https://opendata.portdebarcelona.cat/dataset"
DIRECT_URLS = {
    "arrivals": {
        2024: f"{_D}/478fa90f-2998-4431-b163-6570209536ba/resource/1dfe46aa-b84e-4de2-b2b3-88b063d022e6/download/escales_arribades_2024.csv",
        2025: f"{_D}/478fa90f-2998-4431-b163-6570209536ba/resource/b8966d7a-d570-4256-bd1b-b5757ad3a0d6/download/escales_arribades_2025.csv",
        2026: f"{_D}/478fa90f-2998-4431-b163-6570209536ba/resource/b37a4782-1dab-4f63-a5d6-daa9be0c570b/download/escales_arribades_2026.csv",
    },
    "forecast_7d": f"{_D}/21315800-f5c7-40b1-9154-716272108775/resource/d7a6cc76-0795-48a3-90ea-b5fa8e6ee599/download/arribadessetdies.csv",
    "in_port": f"{_D}/c6f3045b-8aee-476e-9ea3-7a46c453e04a/resource/7e75a37e-bafc-43fc-8b0a-02c0e051d8e5/download/portbcnvaixellsavui.csv",
    "today_arrivals": f"{_D}/342fe09b-017b-4019-a743-ee773f09befd/resource/72f0fc9e-b4b4-4a61-a0fb-e7b65b601b4d/download/arribadesavui.csv",
    "ships": f"{_D}/aad90c30-918b-4ae3-96a9-ed2ff176a25c/resource/54ee93b2-48a5-45db-a433-68deab63e72a/download/vaixells.csv",
}

# Dataset slugs on the portal. If one changes, run `python -m portbcn datasets`
# to list the current ones and update it here.
DATASETS = {
    "arrivals": "escales-arribades",                         # yearly CSVs, 2015 → today
    "departures": "escales-sortides",                        # yearly CSVs, 2015 → today
    "forecast_7d": "arribades-previstes-pels-propers-7-dies",  # updated hourly
    "forecast_ops": "arribades-a-7-dies-molls-ops",          # next 7 days at shore-power berths
    "in_port": "vaixells-en-port",                           # ships docking / docked today
    "cruise_ferry": "previsio-de-creuers-i-ferris",          # today's cruise & ferry list
    "ships": "fitxers-mestres---vaixells",                   # ship master data
}
# Found by keyword search at runtime (slug not confirmed)
SEARCH_DATASETS = {
    "today": "Arribades i sortides previstes per avui",
}

# Regex on ship-type text that marks a cruise ship (check `python -m portbcn types`)
# In the port data cruise ships are "Passatge" (ferries are "Transbordadors")
CRUISE_PATTERN = r"^PASSATGE|CRUCER|CRUISE|CREUER"

# Live AIS: area we listen to = port + approaches, about 25 nm around Barcelona
# [[lat_min, lon_min], [lat_max, lon_max]]
AIS_BBOX = [[41.00, 1.75], [41.70, 2.65]]
# Port area (harbour basins from Port Vell to the south docks). Ships inside = "in port". APPROXIMATE.
PORT_AREA = [[41.290, 2.100], [41.386, 2.195]]
# Reference point for distance / "heading to port" (near the harbour entrance). APPROXIMATE.
PORT_POINT = (41.335, 2.170)
AIS_URL = "wss://stream.aisstream.io/v0/stream"

# Approximate terminal positions, used to place ships on the map when no live AIS
# feed is available. APPROXIMATE – for display only.
TERMINAL_COORDS = {
    "A": (41.3560, 2.1735), "B": (41.3548, 2.1715), "C": (41.3537, 2.1697),
    "D": (41.3526, 2.1680), "E": (41.3515, 2.1662), "G": (41.3505, 2.1645),
    "H": (41.3495, 2.1628), "N": (41.3712, 2.1795), "S": (41.3700, 2.1782),
}


def _load_env(path):
    """Read KEY=value lines from .env into os.environ (no extra package needed)."""
    import os
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_load_env(ROOT / ".env")  # secrets live here; .env is in .gitignore
