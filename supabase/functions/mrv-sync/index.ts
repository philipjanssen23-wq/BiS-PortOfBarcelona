// mrv-sync: downloads the EU MRV (THETIS-MRV) public emission report for one or more years,
// streams through the xlsx and keeps only ships that call at Barcelona as cruise ships.
import { Unzip, UnzipInflate } from "npm:fflate@0.8.2";
import { createClient } from "npm:@supabase/supabase-js@2";

const BASE = "https://mrv.emsa.europa.eu/api/public-emission-report";
const dec = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");

function siText(p: string): string {
  let s = "", idx = 0;
  while (true) {
    const a = p.indexOf("<t", idx); if (a < 0) break;
    const ch = p[a + 2];
    const b = p.indexOf(">", a);
    if (ch !== ">" && ch !== " ") { idx = b; continue; }
    const c = p.indexOf("</t>", b); if (c < 0) break;
    s += p.slice(b + 1, c); idx = c + 4;
  }
  return dec(s);
}
function cells(row: string, sst: string[]): Record<string, string> {
  const o: Record<string, string> = {};
  const parts = row.split("<c ");
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    const r1 = p.indexOf('r="'); if (r1 < 0) continue;
    let j = r1 + 3, col = "";
    while (p.charCodeAt(j) >= 65 && p.charCodeAt(j) <= 90) col += p[j++];
    const tag = p.slice(0, p.indexOf(">"));
    const isS = tag.indexOf('t="s"') >= 0;
    const v1 = p.indexOf("<v>");
    let v: string | undefined;
    if (v1 >= 0) v = p.slice(v1 + 3, p.indexOf("</v>", v1));
    else { const t1 = p.indexOf("<t"); if (t1 >= 0) v = siText(p.slice(t1)); }
    if (v === undefined) continue;
    o[col] = isS ? sst[+v] : dec(v);
  }
  return o;
}
const num = (x: unknown) => { const n = parseFloat(String(x ?? "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
const imoKey = (x: unknown) => String(x ?? "").trim().replace(/\.0+$/, "");

Deno.serve(async (req) => {
  const t0 = performance.now();
  const body = await req.json().catch(() => ({}));
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: imoRows, error: e1 } = await sb.from("cruise_imos").select("imo");
  if (e1) return Response.json({ error: e1.message }, { status: 500 });
  const want = new Set((imoRows ?? []).map((r: { imo: number }) => String(r.imo)));

  const files = await (await fetch(`${BASE}/downloadable-files`)).json();
  const years: number[] = body.years ?? [2024];
  const report: unknown[] = [];
  for (const year of years) {
    const f = files.results.find((x: { reportingPeriod: number }) => x.reportingPeriod === year);
    if (!f) { report.push({ year, error: "no file" }); continue; }
    const r = await fetch(`${BASE}/reporting-period-document/binary/${year}/${f.version}`, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (r.status !== 200) { report.push({ year, status: r.status }); continue; }
    const sst: string[] = [];
    let sstBuf = "";
    type St = { buf: string; header: Record<string, string> | null; imoCol: string; rows: number; hits: Record<string, string>[]; sample: string[] };
    const sheets: Record<string, St> = {};
    const uz = new Unzip(); uz.register(UnzipInflate);
    uz.onfile = (file) => {
      const isSst = file.name === "xl/sharedStrings.xml";
      const sm = file.name.match(/^xl\/worksheets\/(sheet\d+)\.xml$/);
      if (!isSst && !sm) return;
      const td = new TextDecoder();
      if (sm) sheets[sm[1]] = { buf: "", header: null, imoCol: "A", rows: 0, hits: [], sample: [] };
      file.ondata = (err, chunk, final) => {
        if (err) throw err;
        const txt = td.decode(chunk, { stream: !final });
        if (isSst) {
          sstBuf += txt;
          let k;
          while ((k = sstBuf.indexOf("</si>")) >= 0) {
            const s = sstBuf.indexOf("<si>");
            sst.push(siText(sstBuf.slice(s + 4, k)));
            sstBuf = sstBuf.slice(k + 5);
          }
          return;
        }
        const st = sheets[sm![1]];
        st.buf += txt;
        let k;
        while ((k = st.buf.indexOf("</row>")) >= 0) {
          const row = st.buf.slice(0, k);
          st.buf = st.buf.slice(k + 6);
          st.rows++;
          if (row.indexOf("<c ") < 0) continue;
          if (!st.header) {
            const c = cells(row, sst);
            const col = Object.entries(c).find(([, v]) => /^IMO Number$/i.test(v.trim()));
            if (col) { st.header = c; st.imoCol = col[0]; }
            continue;
          }
          // cheap check: pull the IMO cell only
          const tagAt = row.indexOf(`r="${st.imoCol}`);
          if (tagAt < 0) continue;
          const cEnd = row.indexOf("</c>", tagAt);
          const seg = row.slice(tagAt, cEnd < 0 ? undefined : cEnd);
          const v1 = seg.indexOf("<v>");
          let v: string | undefined;
          if (v1 >= 0) {
            v = seg.slice(v1 + 3, seg.indexOf("</v>", v1));
            if (seg.slice(0, seg.indexOf(">")).indexOf('t="s"') >= 0) v = sst[+v];
          } else { const t1 = seg.indexOf("<t"); if (t1 >= 0) v = siText(seg.slice(t1)); }
          if (st.sample.length < 3) st.sample.push(String(v));
          if (v !== undefined && want.has(imoKey(v))) {
            const c = cells(row, sst);
            const o: Record<string, string> = {};
            for (const [col, h] of Object.entries(st.header)) if (c[col] !== undefined && o[h] === undefined) o[h] = c[col];
            st.hits.push(o);
          }
        }
      };
      file.start();
    };
    const reader = r.body!.getReader();
    while (true) { const { done, value } = await reader.read(); if (done) break; uz.push(value); }
    uz.push(new Uint8Array(0), true);

    for (const [sheet, st] of Object.entries(sheets)) {
      if (!st.header) continue;
      const H = Object.values(st.header);
      const find = (re: RegExp, not?: RegExp) => H.find((h) => re.test(h) && !(not && not.test(h)));
      const hName = find(/^Name$/i), hType = find(/Ship type/i);
      const hCo2 = find(/^Total CO.? emissions \[m tonnes\]/i);
      const hBerth = find(/^CO.? emissions which occurred within ports under a MS jurisdiction at berth/i);
      const hFuel = find(/^Total fuel consumption \[m tonnes\]/i);
      const hSea = find(/^Time spent at sea \[hours\]/i);
      const rows = st.hits.map((o) => ({
        imo: +imoKey(o["IMO Number"]), year, sheet: sheet === "sheet1" ? "full" : sheet, version: f.version,
        name: hName ? o[hName] ?? null : null, ship_type: hType ? o[hType] ?? null : null,
        co2_total: num(hCo2 && o[hCo2]), co2_berth: num(hBerth && o[hBerth]), fuel_total: num(hFuel && o[hFuel]), hours_sea: num(hSea && o[hSea]),
        data: o, fetched_at: new Date().toISOString(),
      }));
      if (rows.length) {
        const { error } = await sb.from("mrv_ships").upsert(rows, { onConflict: "imo,year,sheet" });
        if (error) report.push({ year, sheet, error: error.message });
      }
      report.push({ year, sheet, version: f.version, rowsScanned: st.rows, imoCol: st.imoCol, matched: rows.length, sample: st.sample });
    }
  }
  return Response.json({ ms: Math.round(performance.now() - t0), want: want.size, report });
});
