"""Live ship positions from aisstream.io (free AIS stream over WebSocket).

Needs a free API key from https://aisstream.io, stored in `.env` as
    AISSTREAM_API_KEY=...

Two ways to use it:
    live_positions(seconds)   listen for N seconds, return one table (used by the CLI)
    TRACKER.start()           keep listening in the background (used by the web server)

Every ship gets a status:
    in_port         inside the port area, stopped (at berth)
    moving_in_port  inside the port area, moving (berthing / unberthing)
    arriving        outside the port, heading for it (distance and ETA given)
    leaving         outside the port, moving away (or was seen in port earlier)
    anchored        outside the port, stopped (usually waiting for a berth)
    passing         outside the port, moving but not towards or away from it
"""
import asyncio
import json
import math
import os
import threading
import time
from collections import deque
from datetime import datetime, timezone

import pandas as pd

from .config import AIS_BBOX, AIS_URL, PORT_AREA, PORT_POINT

STALE_MIN = 30      # drop ships not heard from for this many minutes
STOPPED_KN = 1.0    # below this speed a ship counts as stopped
NM = 1852.0


# ---------- geometry ----------
def dist_nm(lat1, lon1, lat2, lon2):
    """Great-circle distance in nautical miles."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(a)) / NM


def bearing(lat1, lon1, lat2, lon2):
    """Compass bearing (0-360) from point 1 to point 2."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    x = math.sin(dl) * math.cos(p2)
    y = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def angle_diff(a, b):
    return abs((a - b + 180) % 360 - 180)


def in_port_area(lat, lon):
    (la0, lo0), (la1, lo1) = PORT_AREA
    return la0 <= lat <= la1 and lo0 <= lon <= lo1


def classify(ship, seen_in_port=False):
    """Return (status, distance_nm, eta_min) for one ship."""
    lat, lon = ship["lat"], ship["lon"]
    sog = ship.get("sog_kn") or 0
    cog = ship.get("cog")
    d = dist_nm(lat, lon, *PORT_POINT)
    if in_port_area(lat, lon):
        return ("in_port" if sog < STOPPED_KN else "moving_in_port"), round(d, 1), None
    if sog < STOPPED_KN:
        return "anchored", round(d, 1), None

    # 1) trend of the distance over the recorded track (most reliable)
    trend = None
    track = ship.get("track") or []
    if len(track) >= 2 and track[-1][0] - track[0][0] >= 90:      # at least 90 s apart
        d0 = dist_nm(track[0][1], track[0][2], *PORT_POINT)
        if abs(d - d0) > 0.05:
            trend = "arriving" if d < d0 else "leaving"
    # 2) otherwise the course compared with the direction of the port
    if trend is None and cog is not None and cog < 360:
        diff = angle_diff(cog, bearing(lat, lon, *PORT_POINT))
        trend = "arriving" if diff < 40 else "leaving" if diff > 140 else None

    dest = (ship.get("destination") or "").upper()
    heading_bcn = any(k in dest for k in ("BARCELONA", "BCN", "ESBCN", "BARNA"))
    if seen_in_port and trend != "arriving":
        status = "leaving"
    elif trend:
        status = trend
    elif heading_bcn:
        status = "arriving"
    else:
        status = "passing"
    if status == "leaving" and heading_bcn and trend is None:
        status = "arriving"
    eta = round(d / sog * 60) if status == "arriving" and sog > 0 else None
    return status, round(d, 1), eta


# ---------- tracker ----------
class Tracker:
    """Keeps the WebSocket open and remembers the latest state of every ship."""

    def __init__(self):
        self.ships, self.static, self.seen_in_port = {}, {}, set()
        self.lock = threading.Lock()
        self.started_at = None
        self.last_message = None
        self.error = None
        self._thread = None

    # -- message handling
    def handle(self, msg):
        meta = msg.get("MetaData", {})
        mmsi = meta.get("MMSI")
        if mmsi is None:
            return
        now = time.time()
        with self.lock:
            self.last_message = now
            if msg.get("MessageType") == "PositionReport":
                p = msg["Message"]["PositionReport"]
                lat = p.get("Latitude", meta.get("latitude"))
                lon = p.get("Longitude", meta.get("longitude"))
                if lat is None or lon is None:
                    return
                s = self.ships.setdefault(mmsi, {"mmsi": mmsi, "track": deque(maxlen=40)})
                s.update({
                    "name": (meta.get("ShipName") or "").strip() or s.get("name", ""),
                    "lat": lat, "lon": lon, "sog_kn": p.get("Sog"), "cog": p.get("Cog"),
                    "heading": p.get("TrueHeading"), "nav_status": p.get("NavigationalStatus"),
                    "time_utc": meta.get("time_utc") or datetime.now(timezone.utc).isoformat(),
                    "seen": now,
                })
                tr = s["track"]
                if not tr or now - tr[-1][0] > 60 or dist_nm(tr[-1][1], tr[-1][2], lat, lon) > 0.03:
                    tr.append((now, lat, lon))
                if in_port_area(lat, lon) and (p.get("Sog") or 0) < STOPPED_KN:
                    self.seen_in_port.add(mmsi)
            elif msg.get("MessageType") == "ShipStaticData":
                sd = msg["Message"]["ShipStaticData"]
                dim = sd.get("Dimension") or {}
                length = (dim.get("A") or 0) + (dim.get("B") or 0)
                eta = sd.get("Eta") or {}
                self.static[mmsi] = {
                    "imo": sd.get("ImoNumber") or None, "ais_type": sd.get("Type"),
                    "length_m": length or None,
                    "destination": (sd.get("Destination") or "").strip(),
                    "ais_eta": (f"{eta.get('Day'):02d}/{eta.get('Month'):02d} {eta.get('Hour'):02d}:{eta.get('Minute'):02d}"
                                if eta.get("Month") and eta.get("Day") else None),
                    "call_sign": (sd.get("CallSign") or "").strip(),
                }

    # -- output
    def snapshot(self):
        now = time.time()
        rows = []
        with self.lock:
            for mmsi, s in list(self.ships.items()):
                if now - s["seen"] > STALE_MIN * 60:
                    continue
                row = {k: v for k, v in s.items() if k not in ("track", "seen")}
                row.update(self.static.get(mmsi, {}))
                row["track"] = [[round(a, 5), round(b, 5)] for _, a, b in s["track"]]
                row["age_s"] = round(now - s["seen"])
                status, d, eta = classify({**row, "track": list(s["track"])}, mmsi in self.seen_in_port)
                t = row.get("ais_type")
                row.update(status=status, distance_nm=d, eta_min=eta,
                           passenger=isinstance(t, int) and 60 <= t <= 69,
                           large_passenger=isinstance(t, int) and 60 <= t <= 69 and (row.get("length_m") or 0) >= 150)
                rows.append(row)
        return rows

    def status(self):
        return {"running": bool(self._thread and self._thread.is_alive()),
                "listening_since": self.started_at, "last_message_s_ago":
                    round(time.time() - self.last_message) if self.last_message else None,
                "ships": len(self.ships), "error": self.error}

    # -- connection
    async def _run(self, api_key, bbox, stop_after=None):
        import websockets  # imported here so the rest of the package works without it
        sub = {"APIKey": api_key, "BoundingBoxes": [bbox],
               "FilterMessageTypes": ["PositionReport", "ShipStaticData"]}
        end = time.time() + stop_after if stop_after else None
        backoff = 2
        while end is None or time.time() < end:
            try:
                async with websockets.connect(AIS_URL, ping_interval=20) as ws:
                    await ws.send(json.dumps(sub))
                    self.error, backoff = None, 2
                    while end is None or time.time() < end:
                        timeout = max(0.1, end - time.time()) if end else 120
                        try:
                            raw = await asyncio.wait_for(ws.recv(), timeout=timeout)
                        except asyncio.TimeoutError:
                            if end:
                                return
                            break           # silent for 2 min: reconnect
                        msg = json.loads(raw)
                        if "error" in msg:
                            raise RuntimeError(msg["error"])
                        self.handle(msg)
            except Exception as e:
                self.error = f"{type(e).__name__}: {e}"
                if "api key" in str(e).lower():
                    raise
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 60)

    def start(self, api_key=None, bbox=None):
        """Listen in a background thread (for the web server)."""
        if self._thread and self._thread.is_alive():
            return
        key = _key(api_key)
        self.started_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
        self._thread = threading.Thread(
            target=lambda: asyncio.run(self._run(key, bbox or AIS_BBOX)), daemon=True)
        self._thread.start()

    def collect(self, seconds, api_key=None, bbox=None):
        """Listen for `seconds`, blocking (for the CLI)."""
        self.started_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
        asyncio.run(self._run(_key(api_key), bbox or AIS_BBOX, stop_after=seconds))
        return self.snapshot()


def _key(api_key=None):
    key = api_key or os.environ.get("AISSTREAM_API_KEY")
    if not key:
        raise RuntimeError("Set AISSTREAM_API_KEY in .env (free key from https://aisstream.io)")
    return key


TRACKER = Tracker()

ORDER = ["arriving", "leaving", "anchored", "moving_in_port", "in_port", "passing"]


def live_positions(seconds=60, api_key=None, bbox=None):
    """Listen for `seconds` and return every ship seen, with its status."""
    t = Tracker()
    rows = t.collect(seconds, api_key, bbox)
    df = pd.DataFrame(rows)
    if df.empty:
        if t.error:
            print(f"  AIS feed problem: {t.error}")
        return df
    df["track_points"] = df.pop("track").apply(len)
    df["_o"] = df["status"].map(ORDER.index)
    return df.sort_values(["_o", "eta_min", "distance_nm"]).drop(columns="_o")
