-- World board, phase 1 (project doc "world-map-plan", 10 Dec 2026): the data that will decide where land
-- counts anywhere on Earth, without regions set up by hand.
--
-- The world is split into H3 resolution-5 board tiles (about 250 km² each). The job worker prepares a tile
-- the first time it is needed, from one pinned Overture Maps release: water, military land, airports,
-- railways and motorways become off-board areas, and every resolution-7 block of the tile gets its country
-- and city. Countries can be blocked one by one.
--
-- Nothing here changes how claims are judged yet: phase 2 switches the claim rules to these tables and
-- drops regions, districts and exclusion zones. Phones never read any of it.

-- ---------------------------------------------------------------------------------------------
-- H3 in SQL. Cells are still made by h3-js in the worker (no H3 extension on Supabase); these helpers only
-- read an index: its resolution, and its parent by bit arithmetic (the same result as h3-js cellToParent).
-- Layout: 4 bits of resolution at bit 52, then 15 three-bit digits from bit 44 down; unused digits are 7.
-- ---------------------------------------------------------------------------------------------
create or replace function internal.h3_resolution(p_cell bigint) returns integer
language sql immutable parallel safe set search_path = pg_catalog as $$
  select ((p_cell >> 52) & 15)::integer;
$$;

create or replace function internal.h3_parent(p_cell bigint, p_res integer) returns bigint
language sql immutable parallel safe set search_path = pg_catalog as $$
  select case when p_res between 0 and internal.h3_resolution(p_cell)
              then ((p_cell & (~(15::bigint << 52))) | (p_res::bigint << 52)) | ((1::bigint << (3 * (15 - p_res))) - 1)
         end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The pinned Overture release. One is current at a time; adopting a newer one (phase 2) re-prepares the
-- tiles that hold land. Overture keeps only its latest releases online, so the pin must move every month
-- or two, or new tiles stop preparing.
-- ---------------------------------------------------------------------------------------------
create table internal.board_releases (
  release text primary key check (release ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}\.[0-9]+$'),
  current boolean not null default false,
  adopted_at timestamptz not null default now(),
  adopted_by uuid references auth.users (id) on delete set null
);
create unique index board_releases_one_current on internal.board_releases (current) where current;
insert into internal.board_releases (release, current) values ('2026-11-18.0', true);

create or replace function internal.board_release() returns text
language sql stable security definer set search_path = pg_catalog, internal as $$
  select release from internal.board_releases where current;
$$;

-- ---------------------------------------------------------------------------------------------
-- Board tiles: H3 resolution 5, prepared on demand. pending = waiting for the worker, ready = its areas and
-- blocks are written, failed = the last attempt failed (the job retries with backoff; staff can retry).
-- ---------------------------------------------------------------------------------------------
create table internal.board_tiles (
  tile bigint primary key check (internal.h3_resolution(tile) = 5),
  status text not null default 'pending' check (status in ('pending', 'ready', 'failed')),
  release text,
  prepared_at timestamptz,
  attempts integer not null default 0,
  last_error text,
  counts jsonb not null default '{}',
  requested_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'ready' or (release is not null and prepared_at is not null))
);
create index board_tiles_status_idx on internal.board_tiles (status, updated_at desc);

-- ---------------------------------------------------------------------------------------------
-- Off-board areas: ground that is never part of the board. From the data (source = 'data', per tile and
-- release, clipped to the tile's frame; railways and motorways are kept as strips), or drawn in the back
-- office or approved from a runner's report (phase 2 and 4; kind = 'manual'). Manual places can be
-- sensitive, so phones can never read this table.
-- ---------------------------------------------------------------------------------------------
create table public.off_board_areas (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('water', 'military', 'airport', 'railway', 'motorway', 'manual')),
  source text not null check (source in ('data', 'console', 'report')),
  geom extensions.geography(MultiPolygon, 4326) not null,
  tile bigint,
  release text,
  feature_id text check (char_length(feature_id) <= 120),
  name text check (char_length(name) <= 200),
  reason text check (char_length(reason) <= 500),
  active boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((source = 'data') = (tile is not null)),
  check ((source = 'data') = (release is not null)),
  check ((source = 'data') = (kind <> 'manual'))
);
create index off_board_areas_geom_idx on public.off_board_areas using gist (geom);
create index off_board_areas_tile_idx on public.off_board_areas (tile, kind) where source = 'data';
create index off_board_areas_manual_idx on public.off_board_areas (created_at desc) where source <> 'data';
create trigger off_board_areas_touch before update on public.off_board_areas for each row execute function internal.touch_updated_at();
alter table public.off_board_areas enable row level security;
revoke all on public.off_board_areas from anon, authenticated;
grant all on public.off_board_areas to service_role;

-- ---------------------------------------------------------------------------------------------
-- Place blocks: the country and city of each H3 resolution-7 block (about 5 km²), the key that
-- internal.territory_cells already stores as parent_r7. A block whose country is disputed has none.
-- ---------------------------------------------------------------------------------------------
create table internal.place_blocks (
  block bigint primary key check (internal.h3_resolution(block) = 7),
  tile bigint not null,
  country_code text check (country_code ~ '^[A-Z]{2}$'),
  disputed boolean not null default false,
  city_id text check (char_length(city_id) <= 120),
  city_name text check (char_length(city_name) <= 200),
  release text not null,
  updated_at timestamptz not null default now(),
  check (not (disputed and country_code is not null))
);
create index place_blocks_tile_idx on internal.place_blocks (tile);
create index place_blocks_country_idx on internal.place_blocks (country_code) where country_code is not null;
create index place_blocks_city_idx on internal.place_blocks (city_id) where city_id is not null;

-- ---------------------------------------------------------------------------------------------
-- Countries: a switch each (ISO 3166-1 alpha-2, plus Kosovo's XK). A blocked country awards no new land
-- and hides its land from maps and leaderboards (phase 2). None are blocked at launch.
-- ---------------------------------------------------------------------------------------------
create table public.countries (
  code text primary key check (code ~ '^[A-Z]{2}$'),
  name text not null check (char_length(name) between 2 and 80),
  status text not null default 'open' check (status in ('open', 'blocked')),
  reason text check (char_length(reason) <= 500),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.countries enable row level security;
revoke all on public.countries from anon, authenticated;
grant all on public.countries to service_role;

-- Common English short names.
insert into public.countries (code, name) values
  ('AD', 'Andorra'), ('AE', 'United Arab Emirates'), ('AF', 'Afghanistan'), ('AG', 'Antigua and Barbuda'),
  ('AI', 'Anguilla'), ('AL', 'Albania'), ('AM', 'Armenia'), ('AO', 'Angola'),
  ('AQ', 'Antarctica'), ('AR', 'Argentina'), ('AS', 'American Samoa'), ('AT', 'Austria'),
  ('AU', 'Australia'), ('AW', 'Aruba'), ('AX', 'Åland Islands'), ('AZ', 'Azerbaijan'),
  ('BA', 'Bosnia and Herzegovina'), ('BB', 'Barbados'), ('BD', 'Bangladesh'), ('BE', 'Belgium'),
  ('BF', 'Burkina Faso'), ('BG', 'Bulgaria'), ('BH', 'Bahrain'), ('BI', 'Burundi'),
  ('BJ', 'Benin'), ('BL', 'Saint Barthélemy'), ('BM', 'Bermuda'), ('BN', 'Brunei'),
  ('BO', 'Bolivia'), ('BQ', 'Caribbean Netherlands'), ('BR', 'Brazil'), ('BS', 'Bahamas'),
  ('BT', 'Bhutan'), ('BV', 'Bouvet Island'), ('BW', 'Botswana'), ('BY', 'Belarus'),
  ('BZ', 'Belize'), ('CA', 'Canada'), ('CC', 'Cocos (Keeling) Islands'), ('CD', 'DR Congo'),
  ('CF', 'Central African Republic'), ('CG', 'Republic of the Congo'), ('CH', 'Switzerland'), ('CI', 'Ivory Coast'),
  ('CK', 'Cook Islands'), ('CL', 'Chile'), ('CM', 'Cameroon'), ('CN', 'China'),
  ('CO', 'Colombia'), ('CR', 'Costa Rica'), ('CU', 'Cuba'), ('CV', 'Cape Verde'),
  ('CW', 'Curaçao'), ('CX', 'Christmas Island'), ('CY', 'Cyprus'), ('CZ', 'Czechia'),
  ('DE', 'Germany'), ('DJ', 'Djibouti'), ('DK', 'Denmark'), ('DM', 'Dominica'),
  ('DO', 'Dominican Republic'), ('DZ', 'Algeria'), ('EC', 'Ecuador'), ('EE', 'Estonia'),
  ('EG', 'Egypt'), ('EH', 'Western Sahara'), ('ER', 'Eritrea'), ('ES', 'Spain'),
  ('ET', 'Ethiopia'), ('FI', 'Finland'), ('FJ', 'Fiji'), ('FK', 'Falkland Islands'),
  ('FM', 'Micronesia'), ('FO', 'Faroe Islands'), ('FR', 'France'), ('GA', 'Gabon'),
  ('GB', 'United Kingdom'), ('GD', 'Grenada'), ('GE', 'Georgia'), ('GF', 'French Guiana'),
  ('GG', 'Guernsey'), ('GH', 'Ghana'), ('GI', 'Gibraltar'), ('GL', 'Greenland'),
  ('GM', 'Gambia'), ('GN', 'Guinea'), ('GP', 'Guadeloupe'), ('GQ', 'Equatorial Guinea'),
  ('GR', 'Greece'), ('GS', 'South Georgia'), ('GT', 'Guatemala'), ('GU', 'Guam'),
  ('GW', 'Guinea-Bissau'), ('GY', 'Guyana'), ('HK', 'Hong Kong'), ('HM', 'Heard Island and McDonald Islands'),
  ('HN', 'Honduras'), ('HR', 'Croatia'), ('HT', 'Haiti'), ('HU', 'Hungary'),
  ('ID', 'Indonesia'), ('IE', 'Ireland'), ('IL', 'Israel'), ('IM', 'Isle of Man'),
  ('IN', 'India'), ('IO', 'British Indian Ocean Territory'), ('IQ', 'Iraq'), ('IR', 'Iran'),
  ('IS', 'Iceland'), ('IT', 'Italy'), ('JE', 'Jersey'), ('JM', 'Jamaica'),
  ('JO', 'Jordan'), ('JP', 'Japan'), ('KE', 'Kenya'), ('KG', 'Kyrgyzstan'),
  ('KH', 'Cambodia'), ('KI', 'Kiribati'), ('KM', 'Comoros'), ('KN', 'Saint Kitts and Nevis'),
  ('KP', 'North Korea'), ('KR', 'South Korea'), ('KW', 'Kuwait'), ('KY', 'Cayman Islands'),
  ('KZ', 'Kazakhstan'), ('LA', 'Laos'), ('LB', 'Lebanon'), ('LC', 'Saint Lucia'),
  ('LI', 'Liechtenstein'), ('LK', 'Sri Lanka'), ('LR', 'Liberia'), ('LS', 'Lesotho'),
  ('LT', 'Lithuania'), ('LU', 'Luxembourg'), ('LV', 'Latvia'), ('LY', 'Libya'),
  ('MA', 'Morocco'), ('MC', 'Monaco'), ('MD', 'Moldova'), ('ME', 'Montenegro'),
  ('MF', 'Saint Martin'), ('MG', 'Madagascar'), ('MH', 'Marshall Islands'), ('MK', 'North Macedonia'),
  ('ML', 'Mali'), ('MM', 'Myanmar'), ('MN', 'Mongolia'), ('MO', 'Macau'),
  ('MP', 'Northern Mariana Islands'), ('MQ', 'Martinique'), ('MR', 'Mauritania'), ('MS', 'Montserrat'),
  ('MT', 'Malta'), ('MU', 'Mauritius'), ('MV', 'Maldives'), ('MW', 'Malawi'),
  ('MX', 'Mexico'), ('MY', 'Malaysia'), ('MZ', 'Mozambique'), ('NA', 'Namibia'),
  ('NC', 'New Caledonia'), ('NE', 'Niger'), ('NF', 'Norfolk Island'), ('NG', 'Nigeria'),
  ('NI', 'Nicaragua'), ('NL', 'Netherlands'), ('NO', 'Norway'), ('NP', 'Nepal'),
  ('NR', 'Nauru'), ('NU', 'Niue'), ('NZ', 'New Zealand'), ('OM', 'Oman'),
  ('PA', 'Panama'), ('PE', 'Peru'), ('PF', 'French Polynesia'), ('PG', 'Papua New Guinea'),
  ('PH', 'Philippines'), ('PK', 'Pakistan'), ('PL', 'Poland'), ('PM', 'Saint Pierre and Miquelon'),
  ('PN', 'Pitcairn Islands'), ('PR', 'Puerto Rico'), ('PS', 'Palestine'), ('PT', 'Portugal'),
  ('PW', 'Palau'), ('PY', 'Paraguay'), ('QA', 'Qatar'), ('RE', 'Réunion'),
  ('RO', 'Romania'), ('RS', 'Serbia'), ('RU', 'Russia'), ('RW', 'Rwanda'),
  ('SA', 'Saudi Arabia'), ('SB', 'Solomon Islands'), ('SC', 'Seychelles'), ('SD', 'Sudan'),
  ('SE', 'Sweden'), ('SG', 'Singapore'), ('SH', 'Saint Helena, Ascension and Tristan da Cunha'), ('SI', 'Slovenia'),
  ('SJ', 'Svalbard and Jan Mayen'), ('SK', 'Slovakia'), ('SL', 'Sierra Leone'), ('SM', 'San Marino'),
  ('SN', 'Senegal'), ('SO', 'Somalia'), ('SR', 'Suriname'), ('SS', 'South Sudan'),
  ('ST', 'São Tomé and Príncipe'), ('SV', 'El Salvador'), ('SX', 'Sint Maarten'), ('SY', 'Syria'),
  ('SZ', 'Eswatini'), ('TC', 'Turks and Caicos Islands'), ('TD', 'Chad'), ('TF', 'French Southern and Antarctic Lands'),
  ('TG', 'Togo'), ('TH', 'Thailand'), ('TJ', 'Tajikistan'), ('TK', 'Tokelau'),
  ('TL', 'Timor-Leste'), ('TM', 'Turkmenistan'), ('TN', 'Tunisia'), ('TO', 'Tonga'),
  ('TR', 'Turkey'), ('TT', 'Trinidad and Tobago'), ('TV', 'Tuvalu'), ('TW', 'Taiwan'),
  ('TZ', 'Tanzania'), ('UA', 'Ukraine'), ('UG', 'Uganda'), ('UM', 'United States Minor Outlying Islands'),
  ('US', 'United States'), ('UY', 'Uruguay'), ('UZ', 'Uzbekistan'), ('VA', 'Vatican City'),
  ('VC', 'Saint Vincent and the Grenadines'), ('VE', 'Venezuela'), ('VG', 'British Virgin Islands'), ('VI', 'United States Virgin Islands'),
  ('VN', 'Vietnam'), ('VU', 'Vanuatu'), ('WF', 'Wallis and Futuna'), ('WS', 'Samoa'),
  ('XK', 'Kosovo'), ('YE', 'Yemen'), ('YT', 'Mayotte'), ('ZA', 'South Africa'),
  ('ZM', 'Zambia'), ('ZW', 'Zimbabwe');

-- The worker-only "board" queue (its handler needs DuckDB, a native module the edge runner cannot load).
alter table internal.jobs drop constraint jobs_queue_check;
alter table internal.jobs add constraint jobs_queue_check
  check (queue in ('territory', 'speed', 'publication', 'social', 'notifications', 'media', 'email', 'chat', 'account', 'billing', 'maintenance', 'board'));

-- ---------------------------------------------------------------------------------------------
-- Asking for tiles. Called with the tiles under a loop (phase 2) or the tiles that hold land; returns how
-- many of them are not ready yet. One preparation job per tile at a time; a tile whose job ran out of
-- retries is asked for again by the next request.
-- ---------------------------------------------------------------------------------------------
create or replace function internal.request_board_tiles(p_tiles bigint[]) returns integer
language plpgsql security definer set search_path = pg_catalog, internal as $$
declare
  v_tiles bigint[];
begin
  select array_agg(distinct t) into v_tiles from unnest(p_tiles) t where t is not null and internal.h3_resolution(t) = 5;
  if v_tiles is null then return 0; end if;
  insert into internal.board_tiles (tile) select unnest(v_tiles) on conflict (tile) do nothing;
  perform internal.enqueue_job('board', 'prepare_board_tile', jsonb_build_object('tile', bt.tile::text), 'tile:' || bt.tile::text, now(), 10)
     from internal.board_tiles bt
    where bt.tile = any (v_tiles) and bt.status <> 'ready'
      and not exists (select 1 from internal.jobs j
                       where j.queue = 'board' and j.dedupe_key = 'tile:' || bt.tile::text and j.status in ('queued', 'running'));
  return (select count(*)::integer from internal.board_tiles bt where bt.tile = any (v_tiles) and bt.status <> 'ready');
end $$;

-- The tiles under land that is held today (each claimed cell's resolution-5 parent).
create or replace function internal.land_tiles() returns bigint[]
language sql stable security definer set search_path = pg_catalog, internal as $$
  select coalesce(array_agg(distinct internal.h3_parent(cc.cell, 5)), '{}') from internal.claim_cells cc;
$$;

-- ---------------------------------------------------------------------------------------------
-- Writing a prepared tile. The worker reads the data first, then writes everything for the tile in one
-- short transaction: clear the tile's data areas, add the new ones in batches, set its blocks, finish.
-- ---------------------------------------------------------------------------------------------

-- An attempt starts: the tile row exists, the attempt is counted, and the release to read comes back.
create or replace function internal.start_board_tile(p_tile bigint) returns text
language plpgsql security definer set search_path = pg_catalog, internal as $$
begin
  if p_tile is null or internal.h3_resolution(p_tile) <> 5 then raise exception 'not a board tile: %', p_tile using errcode = '22023'; end if;
  insert into internal.board_tiles (tile, attempts) values (p_tile, 1)
  on conflict (tile) do update set attempts = internal.board_tiles.attempts + 1, updated_at = now();
  return internal.board_release();
end $$;

-- A failed attempt: a tile that never got ready shows as failed; a ready tile (an older preparation) stays
-- ready and keeps its data. The job retries with backoff either way.
create or replace function internal.fail_board_tile(p_tile bigint, p_error text) returns void
language plpgsql security definer set search_path = pg_catalog, internal as $$
begin
  update internal.board_tiles
     set status = case when status = 'ready' then 'ready' else 'failed' end,
         last_error = left(coalesce(p_error, 'unknown error'), 1500), updated_at = now()
   where tile = p_tile;
end $$;

create or replace function internal.clear_board_tile(p_tile bigint) returns integer
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_count integer;
begin
  -- Two preparations of one tile (a job reclaimed after its visibility timeout) write one after the other.
  perform 1 from internal.board_tiles where tile = p_tile for update;
  delete from public.off_board_areas where source = 'data' and tile = p_tile;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- The ground a feature from the data keeps off the board, inside the tile's frame: polygons as they are;
-- lines (railways, motorways, runways) cut to their kept stretches (fractions along the line, outside
-- tunnels) and widened by p_width_m on each side. Points and zero-width lines keep nothing off.
create or replace function internal.board_area_shape(p_wkb text, p_keep jsonb, p_width_m double precision, p_frame extensions.geometry)
returns extensions.geometry
language plpgsql immutable set search_path = pg_catalog, extensions as $$
declare
  g geometry;
  v_parts geometry[];
begin
  g := st_setsrid(st_geomfromwkb(decode(p_wkb, 'hex')), 4326);
  if g is null or st_isempty(g) then return null; end if;
  if not st_isvalid(g) then g := st_makevalid(g); end if;
  if st_dimension(g) = 1 then
    if coalesce(p_width_m, 0) <= 0 then return null; end if;
    if jsonb_typeof(p_keep) = 'array' and st_geometrytype(g) = 'ST_LineString' then
      select array_agg(st_linesubstring(g, k.a, k.b) order by k.a) into v_parts
        from (select greatest(0, least(1, (r ->> 0)::float8)) as a, greatest(0, least(1, (r ->> 1)::float8)) as b
                from jsonb_array_elements(p_keep) r) k
       where k.b > k.a;
      if v_parts is null then return null; end if;
      g := st_collect(v_parts);
    end if;
    g := st_intersection(g, p_frame);
    if g is null or st_isempty(g) then return null; end if;
    g := st_buffer(g::geography, p_width_m, 'quad_segs=2')::geometry;
  elsif st_dimension(g) = 2 then
    g := st_collectionextract(g, 3);
  else
    return null;
  end if;
  g := st_collectionextract(st_intersection(g, p_frame), 3);
  if g is null or st_isempty(g) then return null; end if;
  return st_multi(g);
end $$;

-- One batch of the tile's areas from the data. p_frame: [min_lng, min_lat, max_lng, max_lat], the box that
-- holds every cell of the tile. p_areas: [{"kind": "railway", "id": "<Overture id>", "name": "…",
-- "wkb": "<hex WKB>", "keep": [[0, 0.4], [0.6, 1]] | null, "width_m": 4}].
create or replace function internal.add_board_areas(p_tile bigint, p_release text, p_frame jsonb, p_areas jsonb) returns integer
language plpgsql security definer set search_path = pg_catalog, public, internal, extensions as $$
declare
  v_frame geometry;
  v_count integer;
begin
  if jsonb_typeof(p_frame) <> 'array' or jsonb_array_length(p_frame) <> 4 then raise exception 'frame must be [min_lng, min_lat, max_lng, max_lat]' using errcode = '22023'; end if;
  v_frame := st_makeenvelope((p_frame ->> 0)::float8, (p_frame ->> 1)::float8, (p_frame ->> 2)::float8, (p_frame ->> 3)::float8, 4326);
  insert into public.off_board_areas (kind, source, geom, tile, release, feature_id, name)
  select a.kind, 'data', a.geom::geography, p_tile, p_release, a.feature_id, a.name
    from (select f ->> 'kind' as kind, left(f ->> 'id', 120) as feature_id, left(nullif(btrim(f ->> 'name'), ''), 200) as name,
                 internal.board_area_shape(f ->> 'wkb', f -> 'keep', (f ->> 'width_m')::float8, v_frame) as geom
            from jsonb_array_elements(p_areas) f
           where f ->> 'kind' in ('water', 'military', 'airport', 'railway', 'motorway') and f ? 'wkb') a
   where a.geom is not null;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- Which of the points (block centres, [[lng, lat], …]) a geometry from the data contains or touches, as
-- 0-based positions. The worker asks this of each division area to give blocks their country and city.
create or replace function internal.points_in_geometry(p_wkb text, p_points jsonb) returns integer[]
language plpgsql immutable set search_path = pg_catalog, extensions as $$
declare
  g geometry := st_setsrid(st_geomfromwkb(decode(p_wkb, 'hex')), 4326);
begin
  if g is null or st_isempty(g) then return '{}'; end if;
  if not st_isvalid(g) then g := st_makevalid(g); end if;
  return coalesce((select array_agg((pt.ord - 1)::integer order by pt.ord)
                     from jsonb_array_elements(p_points) with ordinality as pt(p, ord)
                    where st_intersects(g, st_setsrid(st_makepoint((pt.p ->> 0)::float8, (pt.p ->> 1)::float8), 4326))), '{}');
end $$;

-- The tile's blocks with their country and city. p_blocks: [{"block": "<int64>", "country": "PK" | null,
-- "disputed": false, "city_id": "<Overture division id>", "city": "Karachi"}]. Blocks outside the tile are ignored.
create or replace function internal.set_place_blocks(p_tile bigint, p_release text, p_blocks jsonb) returns integer
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_count integer;
begin
  insert into internal.place_blocks (block, tile, country_code, disputed, city_id, city_name, release, updated_at)
  select b.block, p_tile, case when b.disputed then null else b.country end, b.disputed, b.city_id, b.city_name, p_release, now()
    from (select (e ->> 'block')::bigint as block,
                 case when upper(e ->> 'country') ~ '^[A-Z]{2}$' then upper(e ->> 'country') end as country,
                 coalesce((e ->> 'disputed')::boolean, false) as disputed,
                 left(nullif(e ->> 'city_id', ''), 120) as city_id, left(nullif(btrim(e ->> 'city'), ''), 200) as city_name
            from jsonb_array_elements(p_blocks) e) b
   where internal.h3_resolution(b.block) = 7 and internal.h3_parent(b.block, 5) = p_tile
  on conflict (block) do update
    set tile = excluded.tile, country_code = excluded.country_code, disputed = excluded.disputed, city_id = excluded.city_id,
        city_name = excluded.city_name, release = excluded.release, updated_at = now();
  get diagnostics v_count = row_count;
  -- A code the data has and the list does not joins it, open, until someone names it.
  insert into public.countries (code, name)
  select distinct upper(e ->> 'country'), upper(e ->> 'country') from jsonb_array_elements(p_blocks) e
   where upper(e ->> 'country') ~ '^[A-Z]{2}$'
  on conflict (code) do nothing;
  return v_count;
end $$;

-- The tile is ready: counts by kind for the Board data screen.
create or replace function internal.finish_board_tile(p_tile bigint, p_release text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_counts jsonb;
begin
  select coalesce(jsonb_object_agg(kind, n), '{}'::jsonb) into v_counts
    from (select kind, count(*) as n from public.off_board_areas where source = 'data' and tile = p_tile group by kind) k;
  v_counts := v_counts || jsonb_build_object(
    'blocks', (select count(*) from internal.place_blocks where tile = p_tile),
    'countries', (select coalesce(jsonb_agg(distinct country_code order by country_code), '[]'::jsonb) from internal.place_blocks where tile = p_tile and country_code is not null));
  update internal.board_tiles
     set status = 'ready', release = p_release, prepared_at = now(), last_error = null, counts = v_counts, updated_at = now()
   where tile = p_tile;
  return v_counts;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Back office: Board data (permission "territory", like seasons and exclusions)
-- ---------------------------------------------------------------------------------------------
-- An H3 index as the console shows it (hex, as h3-js writes it) or as the database stores it (decimal).
create or replace function internal.parse_h3(p_value text) returns bigint
language plpgsql immutable set search_path = pg_catalog as $$
begin
  if p_value ~ '^[0-9a-fA-F]{15,16}$' and p_value !~ '^[0-9]+$' then
    return ('x' || lpad(lower(p_value), 16, '0'))::bit(64)::bigint;
  end if;
  return p_value::bigint;
exception when others then
  raise exception 'invalid_tile' using errcode = '22023';
end $$;

create or replace function public.ops_board_status(p_limit integer default 100) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal as $$
declare
  v_actor uuid := internal.require_role('territory');
  v_release text := internal.board_release();
begin
  return jsonb_build_object(
    'release', (select jsonb_build_object('release', r.release, 'adopted_at', r.adopted_at) from internal.board_releases r where r.current),
    'tiles', (select jsonb_build_object('total', count(*), 'ready', count(*) filter (where status = 'ready'),
                                        'pending', count(*) filter (where status = 'pending'), 'failed', count(*) filter (where status = 'failed'),
                                        'older_release', count(*) filter (where status = 'ready' and release is distinct from v_release))
                from internal.board_tiles),
    'areas', (select coalesce(jsonb_object_agg(kind, n), '{}'::jsonb)
                from (select kind, count(*) as n from public.off_board_areas where source = 'data' and active group by kind) k),
    'land_tiles', (select jsonb_build_object('total', count(*), 'not_ready', count(*) filter (where coalesce(bt.status, 'missing') <> 'ready'))
                     from unnest(internal.land_tiles()) lt(tile) left join internal.board_tiles bt on bt.tile = lt.tile),
    -- Failing tiles first, then waiting ones, then the most recently prepared.
    'list', (select coalesce(jsonb_agg(t.item order by t.rank, t.sort_at desc), '[]'::jsonb)
               from (select jsonb_build_object(
                              'tile', to_hex(bt.tile), 'status', bt.status, 'release', bt.release, 'prepared_at', bt.prepared_at,
                              'attempts', bt.attempts, 'last_error', bt.last_error, 'counts', bt.counts,
                              'requested_at', bt.requested_at, 'updated_at', bt.updated_at,
                              'city', (select pb.city_name from internal.place_blocks pb where pb.tile = bt.tile and pb.city_name is not null
                                        group by pb.city_name order by count(*) desc, pb.city_name limit 1),
                              'countries', (select coalesce(jsonb_agg(distinct pb.country_code order by pb.country_code), '[]'::jsonb)
                                              from internal.place_blocks pb where pb.tile = bt.tile and pb.country_code is not null),
                              'job', (select jsonb_build_object('status', j.status, 'run_at', j.run_at, 'attempts', j.attempts)
                                        from internal.jobs j
                                       where j.queue = 'board' and j.dedupe_key = 'tile:' || bt.tile::text and j.status in ('queued', 'running')
                                       order by j.id desc limit 1)) as item,
                            case bt.status when 'failed' then 0 when 'pending' then 1 else 2 end as rank,
                            coalesce(bt.prepared_at, bt.updated_at) as sort_at
                       from internal.board_tiles bt
                      order by 2, 3 desc
                      limit least(greatest(coalesce(p_limit, 100), 1), 500)) t)
  );
end $$;

-- Prepare a tile again now (failing, waiting or ready), with fresh retries.
create or replace function public.ops_retry_tile(p_tile text) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_actor uuid := internal.require_role('territory');
  v_tile bigint := internal.parse_h3(p_tile);
begin
  if internal.h3_resolution(v_tile) <> 5 then raise exception 'invalid_tile' using errcode = '22023', detail = 'Board tiles are H3 resolution 5.'; end if;
  insert into internal.board_tiles (tile) values (v_tile) on conflict (tile) do nothing;
  update internal.board_tiles set status = case when status = 'ready' then 'ready' else 'pending' end, attempts = 0, updated_at = now() where tile = v_tile;
  update internal.jobs set attempts = 0, run_at = now(), updated_at = now()
   where queue = 'board' and dedupe_key = 'tile:' || v_tile::text and status = 'queued';
  if not exists (select 1 from internal.jobs j where j.queue = 'board' and j.dedupe_key = 'tile:' || v_tile::text and j.status in ('queued', 'running')) then
    perform internal.enqueue_job('board', 'prepare_board_tile', jsonb_build_object('tile', v_tile::text), 'tile:' || v_tile::text, now(), 10);
  end if;
  perform internal.audit(v_actor, 'staff', 'board_tile_retried', 'board_tile', to_hex(v_tile), '{}');
end $$;

-- Every failing tile again.
create or replace function public.ops_retry_failed_tiles() returns integer
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_actor uuid := internal.require_role('territory');
  v_tiles bigint[];
begin
  select array_agg(tile) into v_tiles from internal.board_tiles where status = 'failed';
  if v_tiles is null then return 0; end if;
  update internal.board_tiles set status = 'pending', attempts = 0, updated_at = now() where tile = any (v_tiles);
  update internal.jobs set attempts = 0, run_at = now(), updated_at = now()
   where queue = 'board' and status = 'queued' and dedupe_key = any (array(select 'tile:' || t::text from unnest(v_tiles) t));
  perform internal.request_board_tiles(v_tiles);
  perform internal.audit(v_actor, 'staff', 'board_tiles_retried', 'board_tile', null, jsonb_build_object('tiles', cardinality(v_tiles)));
  return cardinality(v_tiles);
end $$;

-- Ask for every tile under land that is held today (the first preparation; safe to repeat).
create or replace function public.ops_prepare_land_tiles() returns integer
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_actor uuid := internal.require_role('territory');
  v_tiles bigint[] := internal.land_tiles();
  v_waiting integer := internal.request_board_tiles(v_tiles);
begin
  perform internal.audit(v_actor, 'staff', 'board_land_tiles_requested', 'board_tile', null,
                         jsonb_build_object('tiles', cardinality(v_tiles), 'waiting', v_waiting));
  return v_waiting;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Privileges: the console RPCs for signed-in users (each checks the permission itself); the rest for the
-- service connection (job worker) only.
-- ---------------------------------------------------------------------------------------------
revoke execute on function public.ops_board_status(integer), public.ops_retry_tile(text), public.ops_retry_failed_tiles(),
                           public.ops_prepare_land_tiles()
  from public, anon;
grant execute on function public.ops_board_status(integer), public.ops_retry_tile(text), public.ops_retry_failed_tiles(),
                          public.ops_prepare_land_tiles()
  to authenticated, service_role;

revoke execute on function internal.h3_resolution(bigint), internal.h3_parent(bigint, integer), internal.board_release(),
                           internal.request_board_tiles(bigint[]), internal.land_tiles(), internal.start_board_tile(bigint),
                           internal.fail_board_tile(bigint, text), internal.clear_board_tile(bigint),
                           internal.board_area_shape(text, jsonb, double precision, extensions.geometry),
                           internal.add_board_areas(bigint, text, jsonb, jsonb), internal.points_in_geometry(text, jsonb),
                           internal.set_place_blocks(bigint, text, jsonb), internal.finish_board_tile(bigint, text), internal.parse_h3(text)
  from public, anon, authenticated;
grant execute on function internal.h3_resolution(bigint), internal.h3_parent(bigint, integer), internal.board_release(),
                          internal.request_board_tiles(bigint[]), internal.land_tiles(), internal.start_board_tile(bigint),
                          internal.fail_board_tile(bigint, text), internal.clear_board_tile(bigint),
                          internal.board_area_shape(text, jsonb, double precision, extensions.geometry),
                          internal.add_board_areas(bigint, text, jsonb, jsonb), internal.points_in_geometry(text, jsonb),
                          internal.set_place_blocks(bigint, text, jsonb), internal.finish_board_tile(bigint, text), internal.parse_h3(text)
  to service_role;

comment on table internal.board_tiles is 'World board tiles (H3 resolution 5), prepared on demand by the job worker from the pinned Overture release.';
comment on table public.off_board_areas is 'Ground that is never part of the board: water, military land, airports, railways and motorways from the data, and manual places. Never readable by phones.';
comment on table internal.place_blocks is 'Country and city of each H3 resolution-7 block (territory_cells.parent_r7), from the data''s divisions.';
comment on table public.countries is 'A switch per country: a blocked country awards no new land and hides its land (from phase 2).';
comment on function public.ops_board_status(integer) is 'Board data screen: the pinned release, tile counts, data areas by kind, the tiles that hold land and the tiles that need attention.';

-- ---------------------------------------------------------------------------------------------
-- The first preparation: every tile under land that is held today (on loopfield-dev, Karachi). The jobs
-- wait in the "board" queue until the worker runs.
-- ---------------------------------------------------------------------------------------------
select internal.request_board_tiles(internal.land_tiles());
