"""Shore power (OPS) status of the cruise ships that call at Barcelona, from public cruise line sources.
status: fitted = the line names this ship as fitted or says its whole fleet is fitted
        likely = no ship-level statement, but the line says all ships of this age or class are fitted
        planned = retrofit announced, year in ops_since
        no = line publishes a fitted count and this ship is outside it
        unknown = no public information found
Output: SQL upsert into ships_ref."""
import json, sys
import pandas as pd

S = {
 "msc": "https://www.mscpressarea.com/en_US/press-releases/msc-cruises-connects-to-shore-power-in-new-york-for-the-first-time/",
 "msc24": "https://mscpressarea.com/press-releases/msc-euribia-connects-to-shore-power-in-kiel-for-the-first-time/",
 "explora": "https://www.mscpressarea.com/en_US/press-releases/the-cruise-division-of-msc-group-expands-its-shore-power-plan/",
 "costa_d": "https://cruiseindustrynews.com/cruise-news/2024/06/costa-cruises-connects-to-shore-power-in-kiel/",
 "costa_t": "https://cruiseindustrynews.com/cruise-news/2025/12/costa-toscana-tests-shore-power-in-la-spezia/",
 "aida": "https://carnivalcorporationplc.gcs-web.com/news-releases/news-release-details/aida-president-felix-eichhorn-welcomes-dieter-janecek-aidanova",
 "virgin": "https://en.wikipedia.org/wiki/Virgin_Voyages",
 "hal": "https://www.hollandamerica.com/en/us/newsroom/newsfeed/holland-america-line-completes-shore-power-connectivity-installation",
 "princess": "https://www.seatrade-cruise.com/environmental-health/twenty-years-ago-princess-and-juneau-sparked-cruising-s-shore-power-trend",
 "cunard": "https://www.travelpulse.com/news/cruise/cunard-brings-shore-power-to-entire-fleet",
 "tui": "https://www.meinschiff.com/media/3608/51957943766240/20240918__another_milestone_in_ship_operations.pdf",
 "rcg": "https://cruiseindustrynews.com/cruise-news/2024/01/royal-caribbean-eyes-more-shore-power-installations/",
 "nclh": "https://www.pressreader.com/australia/cruise-weekly/20230607/281530820418575",
 "viking": "https://www.cruiseeurope.com/news/news-ce-press-1646661086/",
 "carnival": "https://www.marinelog.com/passenger/cruiseships/carnival-conquest-will-be-first-ship-to-plug-in-to-shore-power-at-port-miami/",
 "msc25": "https://www.cruisehive.com/msc-celebrates-milestone-back-to-back-shore-power-connections/189176",
 "rci_wonder": "https://royalcaribbeanpresscenter.com/download-fact-sheet-environmental/34",
 "icon_miami": "https://cruiseindustrynews.com/cruise-news/2024/10/royal-caribbeans-icon-set-to-use-shore-power-in-miami-in-november/",
 "rcg25": "https://www.royalcaribbeangroup.com/energy-efficiency",
}

# name: (line, status, since, source key, note)
R = {}
def put(names, line, status, src, note, since=None):
    for n in names: R[n] = (line, status, since, src, note)

put(["MSC WORLD EUROPA", "MSC SEAVIEW", "MSC GRANDIOSA", "MSC SEASIDE", "MSC MERAVIGLIA", "MSC VIRTUOSA", "MSC EURIBIA", "MSC WORLD ASIA"],
    "MSC Cruises", "fitted", "msc", "MSC: every ship built since 2017 has shore power")
put(["MSC FANTASIA"], "MSC Cruises", "fitted", "msc24", "Retrofitted in 2023")
# added 2 Dec 2026: MSC ships built since 2017 that were missing (MSC Group: 18 of 25 ships fitted, all built since 2017)
put(["MSC BELLISSIMA", "MSC SEASHORE", "MSC SEASCAPE", "MSC WORLD AMERICA", "MSC WORLD ASIA"],
    "MSC Cruises", "fitted", "msc25", "MSC: every ship built since 2017 has shore power")
put(["MSC MAGNIFICA"], "MSC Cruises", "fitted", "msc", "Retrofit finished December 2025")
put(["MSC SPLENDIDA", "MSC MUSICA"], "MSC Cruises", "planned", "msc24", "Retrofit announced for 2024, completion not confirmed", since=2026)
put(["MSC ORCHESTRA", "MSC SINFONIA", "MSC ARMONIA", "MSC OPERA", "MSC LIRICA"],
    "MSC Cruises", "no", "msc", "Not among the 18 MSC ships with shore power (2025)")
put(["MSC POESIA"], "MSC Cruises", "fitted", "msc24", "Retrofitted in 2023")
put(["MSC DIVINA"], "MSC Cruises", "unknown", "msc", "MSC does not say whether this ship is fitted")
put(["EXPLORA I", "EXPLORA II", "EXPLORA III"], "Explora Journeys", "fitted", "explora", "All Explora ships have shore power")
put(["COSTA DIADEMA"], "Costa", "fitted", "costa_d", "Used shore power in Kiel since June 2024")
put(["COSTA TOSCANA"], "Costa", "fitted", "costa_t", "Shore power tests in La Spezia, 2025")
put(["COSTA SMERALDA"], "Costa", "likely", "costa_t", "Sister ship of Costa Toscana, same design")
put(["COSTA FASCINOSA", "COSTA FAVOLOSA", "COSTA PACIFICA", "COSTA FORTUNA", "COSTA DELIZIOSA", "COSTA FIRENZE"],
    "Costa", "unknown", "costa_d", "Costa says part of its fleet is fitted, without naming ships")
put(["AIDACOSMA", "AIDASTELLA", "AIDADIVA", "AIDALUNA", "AIDABLU", "AIDAMAR", "AIDABELLA"],
    "AIDA", "fitted", "aida", "AIDA: all ships can use shore power in German ports from 2024")
put(["SCARLET LADY", "VALIANT LADY", "RESILIENT LADY", "BRILLIANT LADY"], "Virgin Voyages", "fitted", "virgin", "All four Virgin ships have shore power")
put(["OOSTERDAM", "NIEUW STATENDAM", "VOLENDAM", "ZUIDERDAM"], "Holland America", "fitted", "hal", "Whole Holland America fleet fitted since Sept 2023")
put(["SKY PRINCESS", "ISLAND PRINCESS", "MAJESTIC PRINCESS", "SAPPHIRE PRINCESS", "CROWN PRINCESS", "EMERALD PRINCESS", "ENCHANTED PRINCESS"],
    "Princess", "fitted", "princess", "All Princess ships outfitted for shore power (2021)")
put(["SUN PRINCESS", "STAR PRINCESS"], "Princess", "likely", "princess", "New since 2024; Princess fits its whole fleet")
put(["QUEEN VICTORIA", "QUEEN MARY 2", "QUEEN ANNE"], "Cunard", "fitted", "cunard", "All Cunard ships can use shore power")
put(["MEIN SCHIFF 1", "MEIN SCHIFF 4", "MEIN SCHIFF 5"], "TUI Cruises", "fitted", "tui", "Fitted (Mein Schiff 4 and 5 in 2020, Mein Schiff 1 in 2023)")
put(["MEIN SCHIFF 2", "MEIN SCHIFF 6", "MEIN SCHIFF 7", "MEIN SCHIFF RELAX", "MEIN SCHIFF FLOW"],
    "TUI Cruises", "likely", "tui", "TUI: whole fleet fitted except Mein Schiff 3 (retrofit 2025); new ships built with it")
put(["EUROPA", "EUROPA 2", "HANSEATIC NATURE"], "Hapag-Lloyd Cruises", "fitted", "tui", "Hapag-Lloyd Cruises fleet equipped for shore power")
put(["ODYSSEY OF THE SEAS", "LEGEND OF THE SEAS"], "Royal Caribbean", "likely", "rcg", "Royal Caribbean Group: every ship delivered since 2020 has shore power")
# added 2 Dec 2026
put(["WONDER OF THE SEAS"], "Royal Caribbean", "fitted", "rci_wonder", "Shore power listed in the ship's environmental fact sheet")
put(["ICON OF THE SEAS"], "Royal Caribbean", "fitted", "icon_miami", "Connected to shore power in Miami, November 2024")
put(["UTOPIA OF THE SEAS", "STAR OF THE SEAS"], "Royal Caribbean", "likely", "rcg25", "Royal Caribbean Group: all new ships are built with shore power")
put(["CELEBRITY BEYOND"], "Celebrity", "likely", "rcg25", "Edge class, delivered 2022; all new Group ships are built with shore power")
put(["CELEBRITY APEX", "CELEBRITY ASCENT", "CELEBRITY XCEL"], "Celebrity", "likely", "rcg", "Edge class, delivered 2020 or later with shore power")
put(["SILVER NOVA", "SILVER RAY", "SILVER DAWN", "SILVER MOON"], "Silversea", "likely", "rcg", "Royal Caribbean Group ship delivered 2020 or later")
put(["OASIS OF THE SEAS", "ALLURE OF THE SEAS", "HARMONY OF THE SEAS", "ANTHEM OF THE SEAS", "VOYAGER OF THE SEAS", "EXPLORER OF THE SEAS",
     "ADVENTURE OF THE SEAS", "BRILLIANCE OF THE SEAS", "SERENADE OF THE SEAS"],
    "Royal Caribbean", "unknown", "rcg", "Royal Caribbean: 8 ships fitted, 6 more planned, not named")
put(["CELEBRITY EQUINOX", "CELEBRITY ECLIPSE", "CELEBRITY SILHOUETTE", "CELEBRITY INFINITY", "CELEBRITY CONSTELLATION"],
    "Celebrity", "unknown", "rcg", "Celebrity: 6 ships fitted, 3 more planned, not named")
put(["NORWEGIAN PRIMA", "NORWEGIAN VIVA", "NORWEGIAN LUNA"], "Norwegian", "likely", "nclh", "Newest NCL class; NCLH aims for about 70% of its fleet fitted")
put(["VISTA", "ALLURA"], "Oceania", "likely", "nclh", "Newest Oceania ships; NCLH aims for about 70% of its fleet fitted")
put(["SEVEN SEAS GRANDEUR", "SEVEN SEAS SPLENDOR"], "Regent", "likely", "nclh", "Newest Regent ships; NCLH aims for about 70% of its fleet fitted")
put(["NORWEGIAN ESCAPE", "NORWEGIAN EPIC", "NORWEGIAN BREAKAWAY", "NORWEGIAN GETAWAY", "NORWEGIAN DAWN", "NORWEGIAN PEARL", "NORWEGIAN SKY",
     "NORWEGIAN JEWEL", "NORWEGIAN GEM", "NORWEGIAN STAR", "MARINA", "RIVIERA", "SIRENA", "NAUTICA", "INSIGNIA", "REGATTA",
     "SEVEN SEAS NAVIGATOR", "SEVEN SEAS VOYAGER", "SEVEN SEAS MARINER"],
    "NCLH", "unknown", "nclh", "NCLH does not say which of its ships are fitted")
put(["VIKING VENUS"], "Viking", "fitted", "viking", "First cruise ship on shore power in Bergen, 2022")
put(["VIKING SATURN", "VIKING STAR", "VIKING JUPITER", "VIKING SEA", "VIKING VESTA", "VIKING SKY", "VIKING MARS", "VIKING NEPTUNE", "VIKING VELA", "VIKING MIRA"],
    "Viking", "likely", "viking", "Sister ship of Viking Venus; Viking uses shore power wherever its ships call")
put(["CARNIVAL LEGEND", "CARNIVAL GLORY", "CARNIVAL FREEDOM", "CARNIVAL DREAM", "CARNIVAL VALOR", "CARNIVAL SPIRIT", "MARDI GRAS"],
    "Carnival", "unknown", "carnival", "Carnival Corporation: about two thirds of ships fitted, not named")

def main():
    rows = json.load(open(sys.argv[1]))          # [{imo, ship}]
    vals = []
    for r in rows:
        k = r["ship"].upper().strip()
        if k not in R: continue
        line, st, since, src, note = R[k]
        ready = {"fitted": True, "likely": True, "no": False}.get(st)
        q = lambda s: "null" if s is None else "'" + str(s).replace("'", "''") + "'"
        vals.append(f"({r['imo']},{q(k)},{q(line)},{q(st)},{since or 'null'},{'null' if ready is None else str(ready).lower()},{q(S[src])},{q(note)},now())")
    print("insert into ships_ref (imo, ship, line, ops_status, ops_since, ops_ready, ops_source, ops_note, updated_at) values\n" + ",\n".join(vals) +
          "\non conflict (imo) do update set ship=excluded.ship, line=excluded.line, ops_status=excluded.ops_status, ops_since=excluded.ops_since,"
          " ops_ready=excluded.ops_ready, ops_source=excluded.ops_source, ops_note=excluded.ops_note, updated_at=now();")
    print(f"-- {len(vals)} ships", file=sys.stderr)

if __name__ == "__main__":
    main()
