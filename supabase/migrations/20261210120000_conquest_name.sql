-- 10 Dec 2026: the layer that never resets is called Conquest, not "All-time map" (owner's request).
-- Renames the existing layers and the name new ones get; nothing else changes.

update public.competitions set name = 'Conquest' where kind = 'permanent' and name = 'All-time map';

/** Conquest for each region with a public race: one permanent layer whose season never ends. */
create or replace function internal.ensure_permanent_layers() returns integer
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  r record;
  v_comp uuid;
  v_made integer := 0;
begin
  for r in
    select rg.id as region_id, rg.exclusion_review_status, rg.exclusion_set_version, pc.id as public_id
      from public.regions rg
      join public.competitions pc on pc.region_id = rg.id and pc.kind = 'public' and pc.status = 'active'
     where not exists (select 1 from public.competitions x where x.region_id = rg.id and x.kind = 'permanent')
  loop
    v_comp := null;
    insert into public.competitions (kind, region_id, name, status) values ('permanent', r.region_id, 'Conquest', 'active')
    on conflict (region_id) where kind = 'permanent' do nothing
    returning id into v_comp;
    if v_comp is null then continue; end if;
    -- Same grid and rules as the region's race.
    insert into public.seasons (competition_id, number, starts_at, ends_at, status, grid_resolution, boundary_band_m,
                                territory_rules_version, speed_rules_version, exclusion_set_version)
    select v_comp, 1, timestamptz '2020-01-01 00:00:00+00', timestamptz '9999-12-31 00:00:00+00', 'active',
           coalesce(s.grid_resolution, 11), coalesce(s.boundary_band_m, 10),
           coalesce(s.territory_rules_version, 'territory-2026.11.0-proposed'), coalesce(s.speed_rules_version, 'speed-2026.11.0-proposed'),
           case when r.exclusion_review_status = 'reviewed' then r.exclusion_set_version end
      from (select 1) as one
      left join lateral (select * from public.seasons s2 where s2.competition_id = r.public_id order by s2.number desc limit 1) s on true;
    v_made := v_made + 1;
  end loop;
  -- The map never ends, so it follows its region's reviewed exclusion set (a race freezes its own per season).
  update public.seasons s
     set exclusion_set_version = case when rg.exclusion_review_status = 'reviewed' then rg.exclusion_set_version end
    from public.competitions c join public.regions rg on rg.id = c.region_id
   where c.id = s.competition_id and c.kind = 'permanent'
     and s.exclusion_set_version is distinct from (case when rg.exclusion_review_status = 'reviewed' then rg.exclusion_set_version end);
  return v_made;
end $$;
