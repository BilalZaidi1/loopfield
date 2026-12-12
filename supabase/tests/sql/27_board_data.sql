-- World board, phase 1: H3 helpers, asking for tiles (one job each, worker-only queue), writing a prepared tile
-- (areas clipped to the frame, lines cut at tunnels and widened, points dropped, blocks checked against the tile),
-- the first preparation of the tiles that hold land, the Board data RPCs and who may call them, and what phones
-- and the SQL editor cannot read.
begin;
select plan(48);

-- Reference values from h3-js: a Karachi cell (resolution 11) and its parents, and the board's test tile.
select is(internal.h3_resolution(627177118556868607), 11, 'the resolution comes from the index');
select is(internal.h3_parent(627177118556868607, 7), 609162720050151423::bigint, 'the resolution-7 parent (block) matches h3-js');
select is(internal.h3_parent(627177118556868607, 5), 600155521013514239::bigint, 'the resolution-5 parent (tile) matches h3-js');
select is(internal.h3_parent(627177118556868607, 0), 577657020954443775::bigint, 'the base cell matches h3-js');
select is(internal.h3_parent(627177118556868607, 11), 627177118556868607::bigint, 'a cell is its own parent at its resolution');
select is(internal.h3_parent(627177118556868607, 12), null, 'there is no parent at a finer resolution');
select is(internal.parse_h3('8542e45bfffffff'), 600155527455965183::bigint, 'the console''s hex index parses');
select is(internal.parse_h3('600155527455965183'), 600155527455965183::bigint, 'so does the decimal one');
select throws_ok($$select internal.parse_h3('not-a-cell')$$, '22023', 'invalid_tile', 'anything else is refused');

-- The pinned release and the countries.
select is(internal.board_release(), '2026-11-18.0', 'one Overture release is pinned');
select is((select count(*)::int from public.countries), 250, 'every country has a switch');
select is((select count(*)::int from public.countries where status = 'blocked'), 0, 'none is blocked at launch');
select is((select name from public.countries where code = 'PK'), 'Pakistan', 'countries have common English names');

-- Asking for tiles ----------------------------------------------------------------------------------------
delete from internal.jobs where queue = 'board';
select is(internal.request_board_tiles(array[600155527455965183, 600155521013514239, 600155527455965183, 627177118556868607]), 2,
          'two distinct tiles wait (a resolution-11 cell is not a tile)');
select is((select count(*)::int from internal.board_tiles where tile in (600155527455965183, 600155521013514239) and status = 'pending'), 2, 'both are pending');
select is((select count(*)::int from internal.jobs where queue = 'board' and kind = 'prepare_board_tile' and status = 'queued'), 2, 'one preparation job each');
select is(internal.request_board_tiles(array[600155527455965183]), 1, 'asking again still reports the tile waiting');
select is((select count(*)::int from internal.jobs where queue = 'board'), 2, 'without a second job');
select is((select payload ->> 'tile' from internal.jobs where queue = 'board' and dedupe_key = 'tile:600155527455965183'), '600155527455965183',
          'the job names its tile in decimal');
select is(internal.request_board_tiles('{}'), 0, 'asking for nothing waits for nothing');

-- Writing a prepared tile ---------------------------------------------------------------------------------
select is(internal.start_board_tile(600155527455965183), '2026-11-18.0', 'an attempt starts with the pinned release');
select is((select attempts from internal.board_tiles where tile = 600155527455965183), 1, 'and is counted');
select throws_ok($$select internal.start_board_tile(627177118556868607)$$, '22023', null, 'only tiles can be prepared');

-- The frame: 66.82–67.03 E, 24.73–24.91 N. A sea polygon reaching outside it, a railway with a tunnel, a point.
select is(internal.add_board_areas(600155527455965183, '2026-11-18.0', '[66.8218, 24.7307, 67.0272, 24.9063]'::jsonb, jsonb_build_array(
  jsonb_build_object('kind', 'water', 'id', 'sea', 'wkb', encode(extensions.st_asbinary(extensions.st_makeenvelope(66.5, 24.5, 67.5, 24.775, 4326)), 'hex')),
  jsonb_build_object('kind', 'railway', 'id', 'rail', 'name', 'Main Line', 'width_m', 4, 'keep', '[[0, 0.4], [0.6, 1]]'::jsonb,
                     'wkb', encode(extensions.st_asbinary(extensions.st_geomfromtext('LINESTRING(66.83 24.845, 67.02 24.845)', 4326)), 'hex')),
  jsonb_build_object('kind', 'airport', 'id', 'dot', 'wkb', encode(extensions.st_asbinary(extensions.st_geomfromtext('POINT(66.95 24.89)', 4326)), 'hex')),
  jsonb_build_object('kind', 'motorway', 'id', 'flat', 'wkb', encode(extensions.st_asbinary(extensions.st_geomfromtext('LINESTRING(66.90 24.80, 66.90 24.85)', 4326)), 'hex')),
  jsonb_build_object('kind', 'manual', 'id', 'sneaky', 'wkb', encode(extensions.st_asbinary(extensions.st_makeenvelope(66.9, 24.8, 66.91, 24.81, 4326)), 'hex')),
  jsonb_build_object('kind', 'water', 'id', 'far', 'wkb', encode(extensions.st_asbinary(extensions.st_makeenvelope(68, 26, 68.1, 26.1, 4326)), 'hex')))),
  2, 'the sea and the railway are kept; a dot, a zero-width line, a manual kind and a shape outside the frame are not');
select ok((select extensions.st_coveredby(geom::extensions.geometry, extensions.st_makeenvelope(66.8218, 24.7307, 67.0272, 24.9063, 4326))
             from public.off_board_areas where feature_id = 'sea'), 'the sea is clipped to the frame');
select ok((select not extensions.st_intersects(geom, extensions.st_setsrid(extensions.st_makepoint(66.925, 24.845), 4326)::extensions.geography)
              and extensions.st_intersects(geom, extensions.st_setsrid(extensions.st_makepoint(66.85, 24.8450271), 4326)::extensions.geography)
             from public.off_board_areas where feature_id = 'rail'), 'the railway keeps a strip either side, but not over its tunnel');
select is((select release from public.off_board_areas where feature_id = 'rail'), '2026-11-18.0', 'areas carry their release');

select is(internal.set_place_blocks(600155527455965183, '2026-11-18.0', '[
  {"block": "609162725653741567", "country": "pk", "city_id": "div-karachi", "city": " Karachi "},
  {"block": "609162725670518783", "country": "XB", "disputed": true, "city": "Karachi"},
  {"block": "609162720050151423", "country": "PK", "city": "Elsewhere"},
  {"block": "609162725687295999", "country": "QZ"}]'::jsonb), 3, 'blocks outside the tile are ignored');
select results_eq($$select block, country_code, disputed, city_name from internal.place_blocks where tile = 600155527455965183 order by block$$,
  $$values (609162725653741567::bigint, 'PK'::text, false, 'Karachi'::text), (609162725670518783::bigint, null::text, true, 'Karachi'::text),
           (609162725687295999::bigint, 'QZ'::text, false, null::text)$$,
  'codes are upper-cased, names trimmed, and a disputed block has no country');
select is((select name from public.countries where code = 'QZ'), 'QZ', 'a code the list lacks joins it, open');

select is((internal.finish_board_tile(600155527455965183, '2026-11-18.0') - 'countries'), '{"water": 1, "railway": 1, "blocks": 3}'::jsonb, 'finishing counts the tile''s areas and blocks');
select results_eq($$select status, release, last_error from internal.board_tiles where tile = 600155527455965183$$,
  $$values ('ready'::text, '2026-11-18.0'::text, null::text)$$, 'the tile is ready');
select internal.fail_board_tile(600155527455965183, 'S3 timed out');
select results_eq($$select status, last_error from internal.board_tiles where tile = 600155527455965183$$,
  $$values ('ready'::text, 'S3 timed out'::text)$$, 'a failed refresh keeps a ready tile ready and notes the error');
select internal.fail_board_tile(600155521013514239, 'S3 timed out');
select is((select status from internal.board_tiles where tile = 600155521013514239), 'failed', 'a tile that never got ready is failing');
select is(internal.clear_board_tile(600155527455965183), 2, 'clearing removes the tile''s data areas');

-- The first preparation: the tiles under held land ------------------------------------------------------------
insert into auth.users (id, email) values ('9e100000-0000-4000-8000-000000000001', 'territory@board.test'),
                                          ('9e200000-0000-4000-8000-000000000002', 'support@board.test'),
                                          ('9e300000-0000-4000-8000-000000000003', 'runner@board.test');
select internal.make_console_user('9e100000-0000-4000-8000-000000000001', 'Territory', array['territory_operator']);
select internal.make_console_user('9e200000-0000-4000-8000-000000000002', 'Support', array['support']);
insert into public.activities (id, user_id, started_at, ended_at) values ('9e400000-0000-4000-8000-000000000004', '9e300000-0000-4000-8000-000000000003', now() - interval '1 hour', now());
insert into public.loop_claims (id, activity_id, user_id, competition_id, season_id, status, rule_version, received_at)
values ('9e500000-0000-4000-8000-000000000005', '9e400000-0000-4000-8000-000000000004', '9e300000-0000-4000-8000-000000000003',
        '00000000-0000-4000-8000-000000000031', '00000000-0000-4000-8000-000000000041', 'eligible', 'territory-2026.11.0-proposed', now());
insert into internal.claim_cells (claim_id, cell) values ('9e500000-0000-4000-8000-000000000005', 627177118556868607);
select is(internal.land_tiles(), array[600155521013514239::bigint], 'held land sits on one tile');

create function pg_temp.as_user(p uuid, aal text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated', 'aal', aal)::text, true);
$$;

set local role authenticated;
select pg_temp.as_user('9e300000-0000-4000-8000-000000000003');
select throws_ok($$select public.ops_board_status()$$, '42501', null, 'a runner cannot read Board data');
select throws_ok($$select count(*) from public.off_board_areas$$, '42501', null, 'phones cannot read off-board areas');
select throws_ok($$select count(*) from public.countries$$, '42501', null, 'or the country switches');
select pg_temp.as_user('9e200000-0000-4000-8000-000000000002');
select throws_ok($$select public.ops_retry_tile('8542e443fffffff')$$, '42501', null, 'support cannot retry tiles');
select pg_temp.as_user('9e100000-0000-4000-8000-000000000001');
select is((public.ops_board_status() -> 'tiles' ->> 'failed')::int, 1, 'a territory operator sees the failing tile');
select is(public.ops_board_status() -> 'list' -> 0 ->> 'tile', '8542e443fffffff', 'failing tiles come first, as hex');
select is((public.ops_board_status() -> 'land_tiles' ->> 'not_ready')::int, 1, 'and that the tile under held land is not ready');
select lives_ok($$select public.ops_retry_tile('8542e443fffffff')$$, 'they retry it');
select is(public.ops_prepare_land_tiles(), 1, 'asking for the land tiles reports one waiting');
reset role;
select results_eq($$select status, attempts from internal.board_tiles where tile = 600155521013514239$$, $$values ('pending'::text, 0)$$,
                  'the retried tile waits again with fresh attempts');
select is((select count(*)::int from internal.jobs where queue = 'board' and dedupe_key = 'tile:600155521013514239' and status = 'queued'), 1,
          'still one job for it');
select is((select count(*)::int from internal.audit_log where action in ('board_tile_retried', 'board_land_tiles_requested')), 2, 'both are audited');

select * from finish();
rollback;
