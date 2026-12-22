-- Tank configuration (single row)
create table if not exists tank_config (
  id                   text primary key default (lower(hex(randomblob(16)))),
  capacity_liters      real not null default 1564,
  low_threshold_liters real not null default 150,
  updated_at           text default current_timestamp
);

insert into tank_config (capacity_liters, low_threshold_liters)
select 1564, 150
where not exists (select 1 from tank_config);

-- Fuel readings
create table if not exists readings (
  id           text primary key default (lower(hex(randomblob(16)))),
  recorded_at  text not null default current_timestamp,
  level_cm     real,                   -- primary measurement (dip-stick / gauge in cm)
  level_liters real,                   -- calculated from level_cm via tank schema (nullable until schema is known)
  is_refill    integer not null default 0,
  notes        text,
  created_at   text default current_timestamp
);

create index if not exists readings_recorded_at_idx on readings (recorded_at desc);

-- Netatmo API credentials and discovered device ids (single row)
create table if not exists netatmo_auth (
  id            integer primary key check (id = 1),
  access_token  text,
  refresh_token text not null,
  expires_at    text,
  relay_id      text,
  thermostat_id text,
  timezone      text,
  last_sync_at  text,
  last_attempt_at text,
  updated_at    text default current_timestamp
);

-- Daily boiler run time from the Netatmo thermostat (sum_boiler_on)
create table if not exists boiler_daily (
  day               text primary key,  -- yyyy-MM-dd in the home timezone
  boiler_on_seconds integer not null,
  fetched_at        text default current_timestamp
);

-- Daily mean outdoor temperature
create table if not exists outdoor_daily (
  day        text primary key,  -- yyyy-MM-dd, solar time (UTC+1)
  mean_c     real not null,
  source     text not null,     -- 'arpav' = regional weather service
  fetched_at text default current_timestamp
);

-- Claimed before each ARPAV request, so page loads reach it at most once a day (single row)
create table if not exists outdoor_sync (
  id              integer primary key check (id = 1),
  last_attempt_at text
);

insert into outdoor_sync (id) values (1) on conflict(id) do nothing;
