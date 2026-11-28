"""Minimal client for the CKAN API used by the Port of Barcelona open-data portal."""
import io
import re

import pandas as pd
import requests

import time

from .config import CKAN_BASE, CKAN_MIRROR

SESSION = requests.Session()
SESSION.headers.update({
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 "
                  "(KHTML, like Gecko) Version/17.0 Safari/605.1.15 (BiS student project)",
    "Accept": "application/json,text/csv,*/*",
})
TIMEOUT = (10, 90)  # (connect, read) seconds


def get(url, **kw):
    """GET with 3 attempts and back-off."""
    last = None
    for attempt in range(3):
        try:
            r = SESSION.get(url, timeout=kw.pop("timeout", TIMEOUT), **kw)
            r.raise_for_status()
            return r
        except requests.RequestException as e:
            last = e
            time.sleep(2 * (attempt + 1))
    raise last


def _call(action, **params):
    """Call the CKAN API on the main portal, then on the mirror if the main one fails."""
    errors = []
    for base in (CKAN_BASE, CKAN_MIRROR):
        try:
            body = get(f"{base}/{action}", params=params).json()
            if body.get("success"):
                return body["result"]
            errors.append(f"{base}: {body.get('error')}")
        except Exception as e:
            errors.append(f"{base}: {type(e).__name__}")
    raise RuntimeError(f"CKAN {action} failed – " + " | ".join(errors))


def list_datasets():
    """All dataset slugs on the portal."""
    return _call("package_list")


def search_datasets(query, rows=20):
    """Datasets matching a text query -> [(slug, title)]."""
    res = _call("package_search", q=query, rows=rows)
    return [(d["name"], d.get("title", "")) for d in res["results"]]


def resources(slug):
    """Resources (files) of a dataset -> list of dicts with id, name, url, last_modified, year."""
    pkg = _call("package_show", id=slug)
    out = []
    for r in pkg["resources"]:
        m = re.search(r"(20\d\d)", f"{r.get('name', '')} {r.get('url', '')}")
        out.append({
            "id": r["id"], "name": r.get("name"), "url": r.get("url"),
            "format": (r.get("format") or "").upper(),
            "last_modified": r.get("last_modified"),
            "datastore": r.get("datastore_active", False),
            "year": int(m.group(1)) if m else None,
        })
    return out


def read_csv_url(url):
    """Download a CSV and parse it, trying common encodings and separators."""
    raw = get(url, timeout=(10, 180)).content
    for enc in ("utf-8-sig", "latin-1"):
        for sep in (",", ";"):
            try:
                df = pd.read_csv(io.BytesIO(raw), sep=sep, encoding=enc, low_memory=False)
                if df.shape[1] > 3:
                    return df
            except Exception:
                continue
    raise ValueError(f"Could not parse CSV from {url}")


def datastore_query(resource_id, filters=None, limit=1000):
    """Query a resource through the CKAN datastore with paging (no full download)."""
    rows, offset = [], 0
    while True:
        params = {"resource_id": resource_id, "limit": limit, "offset": offset}
        if filters:
            import json
            params["filters"] = json.dumps(filters)
        res = _call("datastore_search", **params)
        rows += res["records"]
        offset += limit
        if offset >= res.get("total", 0) or not res["records"]:
            break
    return pd.DataFrame(rows).drop(columns=["_id"], errors="ignore")
