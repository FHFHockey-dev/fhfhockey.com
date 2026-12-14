-- A full manifest stays in PostgreSQL. Each API read exposes one actor-bound page.
create function public.alias_review_preview_page(p_id uuid,p_actor jsonb,p_offset integer,p_limit integer)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  draft public.player_alias_review_previews;
  manifest jsonb;
  targets jsonb;
  page jsonb;
  processed integer;
begin
  if p_offset is null or p_offset<0 or p_limit is null or p_limit not between 1 and 50 then
    raise invalid_parameter_value;
  end if;
  select * into draft from public.player_alias_review_previews where id=p_id and actor=p_actor;
  if not found then return null; end if;
  manifest:=draft.manifest;
  targets:=manifest->'targets';
  processed:=jsonb_array_length(targets);
  select coalesce(jsonb_agg(targets->i order by i),'[]'::jsonb) into page
    from generate_series(p_offset,least(p_offset::bigint+p_limit,processed)::integer-1) i;
  return jsonb_build_object('id',draft.id,'actor',draft.actor,'request',draft.request,'expires_at',draft.expires_at,
    'manifest',(manifest-'targets')||jsonb_build_object('targets',page,'processed',processed,'targetOffset',p_offset,
    'nextTargetOffset',case when p_offset::bigint+p_limit<processed then p_offset+p_limit end));
end $$;
revoke all on function public.alias_review_preview_page(uuid,jsonb,integer,integer) from public,anon,authenticated;
grant execute on function public.alias_review_preview_page(uuid,jsonb,integer,integer) to service_role;
