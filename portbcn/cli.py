"""Command line:  python -m portbcn <command>

  check                        test the connection to the portal (website, API, mirror, direct CSV)
  datasets                     list datasets on the port's portal
  types                        show ship types in the latest arrivals file (to tune the cruise filter)
  history --years 2025 2026    download historical arrivals + departures -> data/processed/
  timetable                    save today's calls, 7-day forecast and OPS-berth forecast
  in-port                      save the ships in port today
  snapshot                     store the current 7-day forecast (run hourly for delay tracking)
  delays                       compare first vs latest published times per call
  ais --seconds 360            save live ships with status: in port / arriving / leaving (needs AISSTREAM_API_KEY)
  serve                        start the local API + dashboard + map on http://127.0.0.1:8000
"""
import argparse

from . import port_data


def main():
    ap = argparse.ArgumentParser(prog="portbcn", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("check")
    sub.add_parser("datasets")
    sub.add_parser("types")
    h = sub.add_parser("history"); h.add_argument("--years", nargs="+", type=int, default=[2023, 2024, 2025, 2026])
    h.add_argument("--all-ships", action="store_true", help="keep all ship types, not only cruise")
    sub.add_parser("timetable")
    sub.add_parser("in-port")
    sub.add_parser("snapshot")
    sub.add_parser("delays")
    a = sub.add_parser("ais"); a.add_argument("--seconds", type=int, default=60)
    s = sub.add_parser("serve"); s.add_argument("--port", type=int, default=8000)
    args = ap.parse_args()

    if args.cmd == "check":
        import time
        from . import ckan
        from .config import CKAN_BASE, CKAN_MIRROR, DIRECT_URLS
        tests = [
            ("Website", "https://opendata.portdebarcelona.cat/en/dataset"),
            ("API (main)", f"{CKAN_BASE}/package_show?id=escales-arribades"),
            ("API (mirror)", f"{CKAN_MIRROR}/package_show?id=escales-arribades"),
            ("Direct CSV (ships in port)", DIRECT_URLS["in_port"]),
            ("Direct CSV (arrivals 2026)", DIRECT_URLS["arrivals"][2026]),
        ]
        for name, url in tests:
            t = time.time()
            try:
                r = ckan.SESSION.get(url, timeout=(10, 60))
                print(f"  {name:30s} HTTP {r.status_code}  {len(r.content)/1e3:8.0f} kB  {time.time()-t:5.1f}s")
            except Exception as e:
                print(f"  {name:30s} FAILED  {type(e).__name__}  {time.time()-t:5.1f}s")

    elif args.cmd == "datasets":
        from . import ckan
        for slug in ckan.list_datasets():
            print(slug)

    elif args.cmd == "types":
        df = port_data.historical_calls("arrivals", [2025], save=False)
        print(df["ship_type"].value_counts().head(30).to_string())

    elif args.cmd == "history":
        for kind in ("arrivals", "departures"):
            df = port_data.historical_calls(kind, args.years)
            if not args.all_ships:
                df = port_data.cruise_only(df)
            print(f"-> {port_data.save(df, f'cruise_{kind}' if not args.all_ships else kind)} ({len(df):,} rows)")

    elif args.cmd == "timetable":
        for name, fn in [("today", port_data.today), ("forecast_7days", port_data.forecast_7days),
                         ("forecast_ops", port_data.forecast_ops)]:
            try:
                df = fn()
                print(f"-> {port_data.save(df, name)} ({len(df):,} rows)")
            except Exception as e:
                print(f"!! {name}: {e}")

    elif args.cmd == "in-port":
        df = port_data.ships_in_port()
        print(f"-> {port_data.save(df, 'in_port_today')} ({len(df):,} rows)")

    elif args.cmd == "snapshot":
        from . import delays
        print(f"Stored {delays.snapshot():,} forecast rows")

    elif args.cmd == "delays":
        from . import delays
        df = delays.delays()
        print(df.to_string(index=False) if not df.empty else "No snapshots yet – run `snapshot` first.")
        if not df.empty:
            port_data.save(df, "delays")

    elif args.cmd == "ais":
        from . import ais
        print(f"Listening to AIS for {args.seconds} s …")
        df = ais.live_positions(args.seconds)
        print(f"-> {port_data.save(df, 'ais_positions')} ({len(df):,} ships)")
        if not df.empty:
            print(df["status"].value_counts().to_string())
            cols = [c for c in ["name", "status", "distance_nm", "eta_min", "sog_kn", "length_m", "destination"] if c in df]
            print(df[df["status"].isin(["arriving", "leaving", "anchored"])][cols].to_string(index=False))

    elif args.cmd == "serve":
        import uvicorn
        uvicorn.run("portbcn.server:app", host="127.0.0.1", port=args.port)


if __name__ == "__main__":
    main()
