-- Supabase schema for the BiS Port of Barcelona project (already applied to project qbfvasephiljmfoijoxk).
-- Kept here as documentation / to rebuild the database in a new project.

-- Live AIS: one row per ship, overwritten every sync
create table public.ships_live (
  mmsi bigint primary key,
  name text, lat double precision not null, lon double precision not null,
  sog_kn real, cog real, heading int, nav_status int,
  imo bigint, ais_type int, length_m int, destination text, ais_eta text, call_sign text,
  status text not null,            -- arriving | leaving | anchored | moving_in_port | in_port | passing
  distance_nm real, eta_min int,
  passenger boolean default false, large_passenger boolean default false,
  seen_in_port boolean default false,
  track jsonb default '[]'::jsonb, -- [[unix_s, lat, lon], ...] last ~40 points
  last_seen timestamptz not null,
  updated_at timestamptz default now()
);
create index on public.ships_live (last_seen);

-- Port of Barcelona open data: port calls (history, forecast, today, in port)
create table public.port_calls (
  dataset text not null,           -- arrivals_2026, departures_2025, forecast_7d, in_port, today
  call_id text not null,           -- ESCALANUM
  ship text, imo bigint, ship_type text, is_cruise boolean default false,
  terminal text, terminal_name text, berth text,
  from_port text, to_port text, from_port_name text, to_port_name text,
  eta timestamptz, etd timestamptz, hours_at_berth real,
  length_m real, operator text, agent text, call_status text,
  raw jsonb,                       -- full original row
  fetched_at timestamptz default now(),
  primary key (dataset, call_id)
);
create index on public.port_calls (eta);
create index on public.port_calls (is_cruise);

-- Hourly copies of the 7-day forecast -> delays
create table public.forecast_snapshots (
  snapshot_at timestamptz not null, call_id text not null,
  ship text, eta timestamptz, etd timestamptz,
  primary key (snapshot_at, call_id)
);

-- Sync log, and cache of the portal's yearly file links (used when the portal API is down)
create table public.sync_runs (
  id bigint generated always as identity primary key,
  job text not null, started_at timestamptz default now(), finished_at timestamptz,
  ok boolean, rows int, message text
);
create table public.resource_links (
  kind text not null, year int not null, url text not null, seen_at timestamptz default now(),
  primary key (kind, year)
);

create view public.call_delays with (security_invoker = true) as
with s as (
  select call_id, ship, eta, etd, snapshot_at,
         row_number() over (partition by call_id order by snapshot_at)      as first_n,
         row_number() over (partition by call_id order by snapshot_at desc) as last_n
  from public.forecast_snapshots
)
select f.call_id, l.ship, f.eta as first_eta, l.eta as latest_eta, f.etd as first_etd, l.etd as latest_etd,
       round(extract(epoch from (l.eta - f.eta)) / 60) as arrival_delay_min,
       round(extract(epoch from (l.etd - f.etd)) / 60) as departure_delay_min,
       case when abs(extract(epoch from (l.eta - f.eta))) <= 900 then 'on time'
            when l.eta > f.eta then 'late' else 'early' end as arrival_status,
       f.snapshot_at as first_seen, l.snapshot_at as last_seen
from s f join s l using (call_id) where f.first_n = 1 and l.last_n = 1;

-- Ships in port have no type column: copy it from the other datasets by IMO
create or replace function public.fill_in_port_types() returns void language sql security definer set search_path = public as $$
  update public.port_calls p set ship_type = s.ship_type, is_cruise = s.is_cruise
  from (select distinct on (imo) imo, ship_type, is_cruise from public.port_calls
        where ship_type is not null and imo is not null order by imo, fetched_at desc) s
  where p.dataset = 'in_port' and p.imo = s.imo;
$$;
revoke execute on function public.fill_in_port_types() from public, anon, authenticated;

-- Read-only public access (website uses the publishable key); writes only by the edge functions
alter table public.ships_live enable row level security;
alter table public.port_calls enable row level security;
alter table public.forecast_snapshots enable row level security;
alter table public.sync_runs enable row level security;
alter table public.resource_links enable row level security;
create policy "public read" on public.ships_live for select to anon, authenticated using (true);
create policy "public read" on public.port_calls for select to anon, authenticated using (true);
create policy "public read" on public.forecast_snapshots for select to anon, authenticated using (true);
create policy "public read" on public.sync_runs for select to anon, authenticated using (true);
create policy "public read" on public.resource_links for select to anon, authenticated using (true);

-- Scheduling (pg_cron + pg_net). Vault holds 'project_url' and 'anon_key'.
create extension if not exists pg_cron;
create extension if not exists pg_net;
-- ais-sync-every-2-min      */2 * * * *   POST /functions/v1/ais-sync   {}
-- port-sync-hourly           7 * * * *    POST /functions/v1/port-sync  {}
-- port-sync-history-nightly 37 3 * * *    POST /functions/v1/port-sync  {"history":"<this year>","kinds":"arrivals,departures","live":false}
-- prune-forecast-snapshots-daily 23 4 * * *  keeps only first + latest snapshot per call (stays within the 500 MB free limit)
-- Example:
-- select cron.schedule('ais-sync-every-2-min', '*/2 * * * *', $$
--   select net.http_post(
--     url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/ais-sync',
--     headers := jsonb_build_object('Content-Type','application/json',
--       'Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'anon_key')),
--     body := '{}'::jsonb, timeout_milliseconds := 10000);
-- $$);

-- The database sets the cruise flag itself on every insert/update ("Passatge" = cruise)
create or replace function public.set_port_call_flags() returns trigger language plpgsql set search_path = public as $$
begin
  new.is_cruise := coalesce(new.ship_type ilike 'passatge%' or new.ship_type ~* 'CRUCER|CRUISE|CREUER', false);
  return new;
end $$;
create trigger port_calls_flags before insert or update on public.port_calls
  for each row execute function public.set_port_call_flags();

-- Reference data for the simulator (loaded by the ref-sync function, daily at 05:17 UTC)
create table public.weather_hourly (ts timestamptz primary key, temp_c real);                    -- Open-Meteo
create table public.grid_daily (day date primary key, generation_mwh real, co2_t real, intensity_t_mwh real); -- Red Electrica
create table public.price_hourly (ts timestamptz primary key, spot_eur_mwh real, pvpc_eur_mwh real); -- Red Electrica
create table public.ships_ref (imo bigint primary key, ship text, gt int, built int, ops_ready boolean, source text, updated_at timestamptz default now());
-- (row level security: public read on all four, same as above)
create view public.cruise_days with (security_invoker = true) as
select (eta at time zone 'Europe/Madrid')::date as day, count(*) as calls, round(sum(hours_at_berth)::numeric, 1) as berth_hours
from public.port_calls where is_cruise and dataset like 'arrivals_%' group by 1;
