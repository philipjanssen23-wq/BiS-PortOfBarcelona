// ais-sync: listens to aisstream.io for ~105 s, classifies every ship around Barcelona
// (arriving / leaving / anchored / moving_in_port / in_port / passing) and upserts public.ships_live.
// Triggered every 2 minutes by pg_cron. Secret needed: AISSTREAM_API_KEY.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const LISTEN_MS = 105_000;
const AIS_URL = "wss://stream.aisstream.io/v0/stream";
const AIS_BBOX = [[41.00, 1.75], [41.70, 2.65]];          // ~25 nm around Barcelona
const PORT_AREA = [[41.290, 2.100], [41.386, 2.195]];      // harbour basins (approx.)
const PORT_POINT: [number, number] = [41.335, 2.170];      // harbour entrance (approx.)
const STOPPED_KN = 1.0;
const TRACK_MAX = 25;
const DROP_AFTER_H = 6;

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } });

// ---------- geometry ----------
const rad = (d: number) => d * Math.PI / 180;
function distNm(a1: number, o1: number, a2: number, o2: number) {
  const p1 = rad(a1), p2 = rad(a2), dp = p2 - p1, dl = rad(o2 - o1);
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h)) / 1852;
}
function bearing(a1: number, o1: number, a2: number, o2: number) {
  const p1 = rad(a1), p2 = rad(a2), dl = rad(o2 - o1);
  const x = Math.sin(dl) * Math.cos(p2);
  const y = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;
}
const angleDiff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
const inPort = (lat: number, lon: number) =>
  lat >= PORT_AREA[0][0] && lat <= PORT_AREA[1][0] && lon >= PORT_AREA[0][1] && lon <= PORT_AREA[1][1];

type Ship = Record<string, any>;

function classify(s: Ship): { status: string; distance_nm: number; eta_min: number | null } {
  const sog = s.sog_kn ?? 0;
  const d = distNm(s.lat, s.lon, ...PORT_POINT);
  const r = (st: string, eta: number | null = null) => ({ status: st, distance_nm: Math.round(d * 10) / 10, eta_min: eta });
  if (inPort(s.lat, s.lon)) return r(sog < STOPPED_KN ? "in_port" : "moving_in_port");
  if (sog < STOPPED_KN) return r("anchored");

  let trend: string | null = null;
  const tr: number[][] = s.track ?? [];
  if (tr.length >= 2 && tr[tr.length - 1][0] - tr[0][0] >= 90) {
    const d0 = distNm(tr[0][1], tr[0][2], ...PORT_POINT);
    if (Math.abs(d - d0) > 0.05) trend = d < d0 ? "arriving" : "leaving";
  }
  if (trend === null && s.cog != null && s.cog < 360) {
    const diff = angleDiff(s.cog, bearing(s.lat, s.lon, ...PORT_POINT));
    trend = diff < 40 ? "arriving" : diff > 140 ? "leaving" : null;
  }
  const dest = String(s.destination ?? "").toUpperCase();
  const toBcn = ["BARCELONA", "BCN", "ESBCN", "BARNA"].some((k) => dest.includes(k));
  let status = s.seen_in_port && trend !== "arriving" ? "leaving" : trend ?? (toBcn ? "arriving" : "passing");
  if (status === "leaving" && toBcn && trend === null) status = "arriving";
  return r(status, status === "arriving" && sog > 0 ? Math.round(d / sog * 60) : null);
}

// ---------- AIS listening ----------
async function listen(apiKey: string): Promise<{ msgs: any[]; error: string | null }> {
  const msgs: any[] = [];
  let error: string | null = null;
  await new Promise<void>((resolve) => {
    const ws = new WebSocket(AIS_URL);
    const done = () => { try { ws.close(); } catch { /* ignore */ } resolve(); };
    const timer = setTimeout(done, LISTEN_MS);
    ws.onopen = () => ws.send(JSON.stringify({
      APIKey: apiKey, BoundingBoxes: [AIS_BBOX], FilterMessageTypes: ["PositionReport", "ShipStaticData"],
    }));
    ws.onmessage = async (ev) => {
      const txt = typeof ev.data === "string" ? ev.data
        : ev.data instanceof Blob ? await ev.data.text() : new TextDecoder().decode(ev.data);
      try {
        const m = JSON.parse(txt);
        if (m.error) { error = String(m.error); clearTimeout(timer); done(); return; }
        msgs.push(m);
      } catch { /* ignore malformed */ }
    };
    ws.onerror = (e) => { error = `websocket error: ${(e as ErrorEvent).message ?? "unknown"}`; };
    ws.onclose = (e) => { if (!error && e.code !== 1000 && e.code !== 1005) error = `closed ${e.code} ${e.reason}`; clearTimeout(timer); resolve(); };
  });
  return { msgs, error };
}

async function run() {
  const { data: runRow } = await db.from("sync_runs").insert({ job: "ais" }).select("id").single();
  const finish = (ok: boolean, rows: number, message: string) =>
    db.from("sync_runs").update({ finished_at: new Date().toISOString(), ok, rows, message }).eq("id", runRow!.id);
  try {
    // tolerate a key pasted with quotes, spaces or the "AISSTREAM_API_KEY=" prefix
    const key = (Deno.env.get("AISSTREAM_API_KEY") ?? "").trim().replace(/^AISSTREAM_API_KEY\s*=\s*/, "").replace(/^["']|["']$/g, "").trim();
    if (!key) throw new Error("AISSTREAM_API_KEY secret not set");
    const keyInfo = `key length ${key.length}`;

    // existing state (tracks, static data, seen_in_port) of ships seen in the last 2 h
    const { data: existing } = await db.from("ships_live")
      .select("mmsi,name,lat,lon,sog_kn,cog,heading,nav_status,imo,ais_type,length_m,destination,ais_eta,call_sign,seen_in_port,track,last_seen")
      .gte("last_seen", new Date(Date.now() - 2 * 3600e3).toISOString());
    const ships = new Map<number, Ship>((existing ?? []).map((s) => [Number(s.mmsi), s]));
    const touched = new Set<number>();

    const { msgs, error } = await listen(key);
    for (const m of msgs) {
      const meta = m.MetaData ?? {};
      const mmsi = Number(meta.MMSI);
      if (!mmsi) continue;
      const s: Ship = ships.get(mmsi) ?? { mmsi, track: [], seen_in_port: false };
      if (m.MessageType === "PositionReport") {
        const p = m.Message.PositionReport;
        const lat = p.Latitude ?? meta.latitude, lon = p.Longitude ?? meta.longitude;
        if (lat == null || lon == null) continue;
        const t = Date.parse(String(meta.time_utc ?? "").replace(" +0000 UTC", "Z").replace(" ", "T")) || Date.now();
        Object.assign(s, {
          name: String(meta.ShipName ?? "").trim() || s.name || null, lat, lon,
          sog_kn: p.Sog, cog: p.Cog, heading: p.TrueHeading, nav_status: p.NavigationalStatus,
          last_seen: new Date(t).toISOString(),
        });
        const tr: number[][] = s.track ?? [];
        const last = tr[tr.length - 1];
        const ts = Math.round(t / 1000);
        if (!last || ts - last[0] > 60 || distNm(last[1], last[2], lat, lon) > 0.03) tr.push([ts, +lat.toFixed(5), +lon.toFixed(5)]);
        s.track = tr.slice(-TRACK_MAX);
        if (inPort(lat, lon) && (p.Sog ?? 0) < STOPPED_KN) s.seen_in_port = true;
      } else if (m.MessageType === "ShipStaticData") {
        const sd = m.Message.ShipStaticData, dim = sd.Dimension ?? {}, eta = sd.Eta ?? {};
        const pad = (n: number) => String(n).padStart(2, "0");
        Object.assign(s, {
          imo: sd.ImoNumber || null, ais_type: sd.Type ?? null,
          length_m: (dim.A ?? 0) + (dim.B ?? 0) || null,
          destination: String(sd.Destination ?? "").trim() || null,
          call_sign: String(sd.CallSign ?? "").trim() || null,
          ais_eta: eta.Month && eta.Day ? `${pad(eta.Day)}/${pad(eta.Month)} ${pad(eta.Hour)}:${pad(eta.Minute)}` : null,
        });
        if (!s.name && sd.Name) s.name = String(sd.Name).trim();
      } else continue;
      ships.set(mmsi, s);
      touched.add(mmsi);
    }

    const rows = [...touched].map((k) => ships.get(k)!).filter((s) => s.lat != null && s.last_seen).map((s) => {
      const t = s.ais_type;
      return {
        mmsi: s.mmsi, name: s.name ?? null, lat: s.lat, lon: s.lon, sog_kn: s.sog_kn ?? null, cog: s.cog ?? null,
        heading: s.heading ?? null, nav_status: s.nav_status ?? null, imo: s.imo ?? null, ais_type: t ?? null,
        length_m: s.length_m ?? null, destination: s.destination ?? null, ais_eta: s.ais_eta ?? null,
        call_sign: s.call_sign ?? null, seen_in_port: !!s.seen_in_port, track: s.track ?? [],
        last_seen: s.last_seen, updated_at: new Date().toISOString(),
        passenger: t >= 60 && t <= 69, large_passenger: t >= 60 && t <= 69 && (s.length_m ?? 0) >= 150,
        ...classify(s),
      };
    });
    for (let i = 0; i < rows.length; i += 500) {
      const { error: e } = await db.from("ships_live").upsert(rows.slice(i, i + 500));
      if (e) throw e;
    }
    await db.from("ships_live").delete().lt("last_seen", new Date(Date.now() - DROP_AFTER_H * 3600e3).toISOString());
    await db.from("sync_runs").delete().lt("started_at", new Date(Date.now() - 3 * 86400e3).toISOString()).eq("job", "ais");
    await finish(!error || msgs.length > 0, rows.length, `${msgs.length} messages${error ? "; " + error + "; " + keyInfo : ""}`);
  } catch (e) {
    await finish(false, 0, e instanceof Error ? e.message : JSON.stringify(e));
  }
}

Deno.serve(async () => {
  // skip if another run started in the last 90 s (protects against double triggers)
  const { data } = await db.from("sync_runs").select("started_at").eq("job", "ais")
    .gte("started_at", new Date(Date.now() - 90_000).toISOString()).limit(1);
  if (data && data.length) return new Response(JSON.stringify({ skipped: true }), { status: 200 });
  EdgeRuntime.waitUntil(run());
  return new Response(JSON.stringify({ started: true }), { status: 202, headers: { "Content-Type": "application/json" } });
});
