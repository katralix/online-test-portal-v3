-- Recycle metadata and lifecycle audit are private.
create table v3_security.recycled_institutions (
  institution_id uuid primary key references public.schools(id) on delete cascade,
  prior_active boolean not null,
  recycled_at timestamptz not null,
  expires_at timestamptz not null,
  actor_id uuid not null,
  last_purge_attempt_at timestamptz
);
create index recycled_institutions_expiry on v3_security.recycled_institutions(expires_at);
alter table v3_security.recycled_institutions enable row level security;
revoke all on v3_security.recycled_institutions from public, anon, authenticated, service_role;

create table v3_security.institution_recycle_audit (
  id bigint generated always as identity primary key,
  institution_id uuid not null,
  actor_id uuid,
  event text not null check (event in ('recycled','restored','purged','cleanup_completed')),
  happened_at timestamptz not null default clock_timestamp()
);
alter table v3_security.institution_recycle_audit enable row level security;
revoke all on v3_security.institution_recycle_audit from public, anon, authenticated, service_role;

create function v3_security.prevent_recycled_institution_activation()
returns trigger language plpgsql security definer set search_path = '' as $
begin
  if new.active and exists(select 1 from v3_security.recycled_institutions r where r.institution_id=new.id) then
    raise exception 'Restore this institution from the Recycle Bin before activating it';
  end if;
  return new;
end;
$;
revoke all on function v3_security.prevent_recycled_institution_activation() from public, anon, authenticated;
create trigger prevent_recycled_institution_activation before update of active on public.schools
for each row execute function v3_security.prevent_recycled_institution_activation();
create table v3_security.institution_deletions (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null unique,
  institution_code text not null,
  actor_id uuid,
  deleted_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz,
  last_cleanup_at timestamptz,
  counts jsonb not null,
  pending_files jsonb not null,
  pending_accounts uuid[] not null
);
alter table v3_security.institution_deletions enable row level security;
revoke all on v3_security.institution_deletions from public, anon, authenticated, service_role;
revoke delete on public.schools from anon, authenticated;

create function v3_security.require_institution_delete_admin(p_actor uuid)
returns void language plpgsql stable set search_path = '' as $$
begin
  if not exists (select 1 from public.profiles where user_id = p_actor and role = 'super_admin') then
    raise exception 'Super administrator access required' using errcode = '42501';
  end if;
end;
$$;
revoke all on function v3_security.require_institution_delete_admin(uuid) from public, anon, authenticated;

create function v3_security.institution_file_is_shared(p_id uuid, p_path text)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.questions q where q.school_id <> p_id and strpos(coalesce(q.image_data,''),p_path)>0)
      or exists (select 1 from public.exam_sessions e where e.school_id <> p_id and strpos(coalesce(e.question_snapshot::text,''),p_path)>0)
      or exists (select 1 from public.schools s where s.id <> p_id and strpos(coalesce(s.logo_url,''),p_path)>0);
$$;
revoke all on function v3_security.institution_file_is_shared(uuid,text) from public, anon, authenticated;

create function v3_security.institution_has_active_exams(p_id uuid)
returns boolean language sql volatile set search_path = '' as $
  select exists (select 1 from public.tests t where t.school_id=p_id and t.published and not t.permanently_closed
      and (t.start_at is null or t.start_at + t.minutes * interval '1 minute' > clock_timestamp()))
    or exists (select 1 from public.exam_sessions e where e.status='in_progress' and e.deadline_at>clock_timestamp()
      and (e.school_id=p_id or exists(select 1 from public.student_accounts a
        join public.students st on st.id=a.student_record_id where a.user_id=e.verified_student_user_id and st.school_id=p_id)));
$;
revoke all on function v3_security.institution_has_active_exams(uuid) from public,anon,authenticated;

create function public.list_recycled_institutions()
returns jsonb language plpgsql security definer set search_path = '' as $
begin
  perform v3_security.require_institution_delete_admin(auth.uid());
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id',s.id,'name',s.name,'code',s.code,'type',s.institution_type,
    'recycled_at',r.recycled_at,'expires_at',r.expires_at) order by r.expires_at),'[]')
    from v3_security.recycled_institutions r join public.schools s on s.id=r.institution_id);
end;
$;
revoke all on function public.list_recycled_institutions() from public,anon,authenticated;
grant execute on function public.list_recycled_institutions() to authenticated;

create function public.move_institution_to_recycle_bin(p_actor uuid,p_id uuid)
returns void language plpgsql security definer set search_path = '' as $
declare prior boolean; moved_at timestamptz;
begin
  perform v3_security.require_institution_delete_admin(p_actor);
  -- Fence exam publication and session starts before checking activity.
  lock table public.schools,public.tests,public.exam_sessions,public.students,public.profiles,public.student_accounts
    in share row exclusive mode;
  perform v3_security.require_institution_delete_admin(p_actor);
  select active into strict prior from public.schools where id=p_id for update;
  if exists(select 1 from public.profiles where school_id=p_id and role='super_admin') then
    raise exception 'An institution attached to a Super Admin account cannot be recycled';
  end if;
  if exists(select 1 from v3_security.recycled_institutions where institution_id=p_id) then
    raise exception 'Institution is already in the Recycle Bin';
  end if;
  if v3_security.institution_has_active_exams(p_id) then raise exception 'Examinations or student sessions are active'; end if;
  moved_at := clock_timestamp();
  insert into v3_security.recycled_institutions(institution_id,prior_active,recycled_at,expires_at,actor_id)
  values(p_id,prior,moved_at,moved_at+interval '720 hours',p_actor);
  update public.schools set active=false,updated_at=moved_at where id=p_id;
  insert into v3_security.institution_recycle_audit(institution_id,actor_id,event) values(p_id,p_actor,'recycled');
end;
$;
revoke all on function public.move_institution_to_recycle_bin(uuid,uuid) from public,anon,authenticated;
grant execute on function public.move_institution_to_recycle_bin(uuid,uuid) to service_role;

create function public.restore_recycled_institution(p_actor uuid,p_id uuid)
returns void language plpgsql security definer set search_path = '' as $
declare item v3_security.recycled_institutions;
begin
  perform v3_security.require_institution_delete_admin(p_actor);
  perform 1 from public.schools where id=p_id for update;
  select * into strict item from v3_security.recycled_institutions where institution_id=p_id for update;
  if item.expires_at<=clock_timestamp() then raise exception 'The 30-day retention period has expired'; end if;
  delete from v3_security.recycled_institutions where institution_id=p_id;
  update public.schools set active=item.prior_active,updated_at=clock_timestamp() where id=p_id;
  insert into v3_security.institution_recycle_audit(institution_id,actor_id,event) values(p_id,p_actor,'restored');
end;
$;
revoke all on function public.restore_recycled_institution(uuid,uuid) from public,anon,authenticated;
grant execute on function public.restore_recycled_institution(uuid,uuid) to service_role;

create function public.preview_institution_deletion(p_actor uuid,p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare institution public.schools; files jsonb; active boolean; shared_count integer;
begin
  if p_actor is not null then perform v3_security.require_institution_delete_admin(p_actor); end if;
  select * into strict institution from public.schools where id=p_id;
  select coalesce(jsonb_agg(jsonb_build_object('bucket',o.bucket_id,'path',o.name,'id',o.id,
      'version',o.version,'updated_at',o.updated_at,'size',o.metadata->>'size')
      order by o.bucket_id,o.name),'[]'::jsonb)
  into files from storage.objects o
  where o.bucket_id in ('school-logos','question-images') and split_part(o.name,'/',1)=p_id::text
    and not v3_security.institution_file_is_shared(p_id,o.name);
  select count(*) into shared_count from storage.objects o
  where o.bucket_id in ('school-logos','question-images') and split_part(o.name,'/',1)=p_id::text
    and v3_security.institution_file_is_shared(p_id,o.name);
  active := v3_security.institution_has_active_exams(p_id);
  return jsonb_build_object('id',p_id,'name',institution.name,'code',institution.code,'blocked',active,
    'files',files,'counts',jsonb_build_object(
      'administrators',(select count(*) from public.profiles where school_id=p_id and role='school_admin'),
      'students',(select count(*) from public.students where school_id=p_id),
      'examinations',(select count(*) from public.tests where school_id=p_id),
      'attempts',(select count(*) from public.attempts where school_id=p_id),
      'results',(select count(*) from public.attempts where school_id=p_id and submitted_at is not null),
      'archived_results',(select count(*) from public.attempt_history where school_id=p_id),
      'files',jsonb_array_length(files),'shared_files_preserved',shared_count));
end;
$$;
revoke all on function public.preview_institution_deletion(uuid,uuid) from public,anon,authenticated;
grant execute on function public.preview_institution_deletion(uuid,uuid) to service_role;

create function public.commit_institution_deletion(p_actor uuid,p_id uuid,p_code text,p_counts jsonb,p_files jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare plan jsonb; history_id uuid; accounts uuid[]; recycle v3_security.recycled_institutions;
begin
  if p_actor is not null then perform v3_security.require_institution_delete_admin(p_actor); end if;
  -- Fence writes for the final check and relational deletion.
  lock table public.schools,public.tests,public.exam_sessions,public.attempts,public.attempt_history,
    public.questions,public.students,public.institution_batches,public.exam_batches,public.profiles,
    public.student_accounts,public.student_password_reset_requests,public.public_candidates,storage.objects
    in share row exclusive mode;
  if p_actor is not null then perform v3_security.require_institution_delete_admin(p_actor); end if;
  select * into recycle from v3_security.recycled_institutions where institution_id=p_id for update;
  if not found then raise exception 'Move this institution to the Recycle Bin first'; end if;
  if p_actor is null and recycle.expires_at>clock_timestamp() then raise exception 'Institution retention period has not expired'; end if;
  if exists(select 1 from public.profiles where school_id=p_id and role='super_admin') then
    raise exception 'An institution attached to a Super Admin account cannot be purged';
  end if;
  if exists(select 1 from public.exam_sessions e join public.student_accounts a on a.user_id=e.verified_student_user_id
      join public.students st on st.id=a.student_record_id where st.school_id=p_id and e.school_id<>p_id)
    or exists(select 1 from public.exam_sessions e join public.tests t on t.id=e.test_id where t.school_id=p_id and e.school_id<>p_id)
    or exists(select 1 from public.attempts a join public.tests t on t.id=a.test_id where t.school_id=p_id and a.school_id<>p_id)
    or exists(select 1 from public.attempt_history a join public.tests t on t.id=a.test_id where t.school_id=p_id and a.school_id<>p_id)
    or exists(select 1 from public.questions q join public.tests t on t.id=q.test_id where t.school_id=p_id and q.school_id<>p_id)
    or exists(select 1 from public.attempts a join public.exam_sessions e on e.id=a.exam_session_id where e.school_id=p_id and a.school_id<>p_id) then
    raise exception 'Institution has cross-institution exam dependencies. Deletion was blocked';
  end if;
  plan := public.preview_institution_deletion(p_actor,p_id);
  if p_code is distinct from plan->>'code' then raise exception 'Institution code does not match'; end if;
  if (plan->>'blocked')::boolean then raise exception 'Examinations or student sessions are active'; end if;
  if p_counts is distinct from plan->'counts' or p_files is distinct from plan->'files' then
    raise exception 'Institution data changed. Review the counts and try again';
  end if;
  select coalesce(array_agg(u order by u),array[]::uuid[]) into accounts
  from (
    select user_id u from public.profiles where school_id=p_id and role='school_admin'
    union select a.user_id from public.student_accounts a join public.students s on s.id=a.student_record_id where s.school_id=p_id
  ) candidates
  where u is distinct from p_actor
    and not exists(select 1 from public.profiles p where p.user_id=u and (p.school_id is distinct from p_id or p.role<>'school_admin'))
    and not exists(select 1 from public.public_candidates c where c.user_id=u)
    and not exists(select 1 from public.student_accounts a join public.students s on s.id=a.student_record_id where a.user_id=u and s.school_id<>p_id)
    and not exists(select 1 from public.exam_sessions e where e.school_id<>p_id and (e.verified_student_user_id=u or e.verified_public_user_id=u))
    and not exists(select 1 from public.student_password_reset_requests r join public.students s on s.id=r.student_record_id where r.resolved_by=u and s.school_id<>p_id)
    and not exists(select 1 from storage.objects o where o.owner_id=u::text
      and not exists(select 1 from jsonb_array_elements(p_files) f where f->>'id'=o.id::text));

  insert into v3_security.institution_deletions(institution_id,institution_code,actor_id,counts,pending_files,pending_accounts)
  values(p_id,p_code,p_actor,p_counts,p_files,accounts) returning id into history_id;
  insert into v3_security.institution_recycle_audit(institution_id,actor_id,event) values(p_id,p_actor,'purged');
  -- Use existing exam guards. Removing dependent records first allows normal exam deletion.
  delete from public.attempts where school_id=p_id;
  delete from public.attempt_history where school_id=p_id;
  delete from public.exam_sessions where school_id=p_id;
  update public.tests set published=false where school_id=p_id and published;
  delete from public.tests where school_id=p_id;
  delete from public.students where school_id=p_id;
  delete from public.institution_batches where school_id=p_id;
  delete from public.schools where id=p_id;
  return history_id;
end;
$$;
revoke all on function public.commit_institution_deletion(uuid,uuid,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.commit_institution_deletion(uuid,uuid,text,jsonb,jsonb) to service_role;

create function public.institution_deletion_cleanup(p_actor uuid,p_job uuid,p_done_files uuid[],p_run_accounts boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare job v3_security.institution_deletions; pending jsonb; accounts uuid[]; account_id uuid;
begin
  if p_actor is not null then perform v3_security.require_institution_delete_admin(p_actor); end if;
  if p_job is null then
    return (select coalesce(jsonb_agg(jsonb_build_object('id',id,'code',institution_code,'deleted_at',deleted_at)
      order by last_cleanup_at nulls first, deleted_at),'[]') from v3_security.institution_deletions where completed_at is null);
  end if;
  select * into strict job from v3_security.institution_deletions where id=p_job for update;
  select coalesce(jsonb_agg(f),'[]') into pending from jsonb_array_elements(job.pending_files) f
    where not (
      (f->>'id')::uuid=any(p_done_files) and (
        v3_security.institution_file_is_shared(job.institution_id,f->>'path')
        or not exists(select 1 from storage.objects o where o.bucket_id=f->>'bucket' and o.name=f->>'path'
            and o.id::text=f->>'id' and o.version is not distinct from f->>'version'
            and to_jsonb(o.updated_at) is not distinct from f->'updated_at')
      )
    );
  accounts := job.pending_accounts;
  if p_run_accounts then
    -- Recheck links while writes are fenced. Auth and audit progress commit together.
    lock table public.exam_sessions,public.profiles,public.student_accounts,
      public.student_password_reset_requests,public.public_candidates,storage.objects
      in share row exclusive mode;
    foreach account_id in array accounts[1:20] loop
      if not exists(select 1 from auth.users where id=account_id)
        or exists(select 1 from public.profiles p where p.user_id=account_id)
        or exists(select 1 from public.student_accounts a where a.user_id=account_id)
        or exists(select 1 from public.public_candidates c where c.user_id=account_id)
        or exists(select 1 from public.exam_sessions e where e.verified_student_user_id=account_id or e.verified_public_user_id=account_id)
        or exists(select 1 from public.student_password_reset_requests r where r.resolved_by=account_id) then
        accounts := array_remove(accounts,account_id);
      elsif not exists(select 1 from storage.objects o where o.owner_id=account_id::text) then
        begin
          delete from auth.users where id=account_id;
          accounts := array_remove(accounts,account_id);
        exception when foreign_key_violation or insufficient_privilege or raise_exception then
          -- Preserve the retry entry if Auth or another dependency refuses deletion.
          null;
        end;
      end if;
    end loop;
  end if;
  update v3_security.institution_deletions set pending_files=pending,pending_accounts=accounts,last_cleanup_at=clock_timestamp(),
    completed_at=case when jsonb_array_length(pending)=0 and cardinality(accounts)=0
      then coalesce(completed_at,clock_timestamp()) end where id=p_job;
  if job.completed_at is null and jsonb_array_length(pending)=0 and cardinality(accounts)=0 then
    insert into v3_security.institution_recycle_audit(institution_id,actor_id,event) values(job.institution_id,p_actor,'cleanup_completed');
  end if;
  return jsonb_build_object('id',p_job,'code',job.institution_code,'files',(
    select coalesce(jsonb_agg(f || jsonb_build_object('state',case
      when v3_security.institution_file_is_shared(job.institution_id,f->>'path') then 'preserve'
      when o.id is null then 'missing'
      when o.id::text=f->>'id' and o.version is not distinct from f->>'version'
        and to_jsonb(o.updated_at) is not distinct from f->'updated_at' then 'remove'
      else 'preserve' end)),'[]') from jsonb_array_elements(pending) f
    left join storage.objects o on o.bucket_id=f->>'bucket' and o.name=f->>'path'),
    'complete',jsonb_array_length(pending)=0 and cardinality(accounts)=0);
end;
$$;
revoke all on function public.institution_deletion_cleanup(uuid,uuid,uuid[],boolean) from public,anon,authenticated;
grant execute on function public.institution_deletion_cleanup(uuid,uuid,uuid[],boolean) to service_role;

create table v3_security.institution_recycle_worker (
  singleton boolean primary key check (singleton),
  secret text not null,
  endpoint text check (endpoint ~ '^https://[a-z0-9]+[.]supabase[.]co/functions/v1/delete-institution
alter table v3_security.institution_recycle_worker enable row level security;
revoke all on v3_security.institution_recycle_worker from public,anon,authenticated,service_role;
insert into v3_security.institution_recycle_worker(singleton, secret) values(true, gen_random_uuid()::text||gen_random_uuid()::text);

create function public.verify_institution_recycle_worker(p_secret text)
returns boolean language sql security definer stable set search_path = '' as $$
  select exists(select 1 from v3_security.institution_recycle_worker where secret=p_secret);
$$;
revoke all on function public.verify_institution_recycle_worker(text) from public,anon,authenticated;
grant execute on function public.verify_institution_recycle_worker(text) to service_role;

create function v3_security.sweep_expired_institutions()
returns integer language plpgsql set search_path = '' as $$
declare item record; plan jsonb; purged integer := 0;
begin
  for item in select institution_id from v3_security.recycled_institutions
      where expires_at<=clock_timestamp()
      order by last_purge_attempt_at nulls first, expires_at limit 5
  loop
    begin
      plan := public.preview_institution_deletion(null,item.institution_id);
      perform public.commit_institution_deletion(null,item.institution_id,plan->>'code',plan->'counts',plan->'files');
      purged := purged+1;
    exception when others then
      -- A blocked or changed institution remains in the bin for later inspection and retry.
      update v3_security.recycled_institutions set last_purge_attempt_at=clock_timestamp()
        where institution_id=item.institution_id;
    end;
  end loop;
  return purged;
end;
$$;
revoke all on function v3_security.sweep_expired_institutions() from public,anon,authenticated,service_role;

create function v3_security.run_institution_recycle_schedule()
returns void language plpgsql set search_path = '' as $$
declare worker_secret text; worker_endpoint text;
begin
  select secret, endpoint into strict worker_secret, worker_endpoint from v3_security.institution_recycle_worker;
  if worker_endpoint is null then return; end if;
  perform v3_security.sweep_expired_institutions();
  if exists(select 1 from v3_security.institution_deletions where completed_at is null) then
    perform net.http_post(
      url := worker_endpoint,
      body := '{"action":"scheduled_cleanup"}'::jsonb,
      headers := jsonb_build_object('Content-Type','application/json','X-Katralix-Recycle-Worker',worker_secret),
      timeout_milliseconds := 60000
    );
  end if;
end;
$$;
revoke all on function v3_security.run_institution_recycle_schedule() from public,anon,authenticated,service_role;

-- After deploying the worker, set the private endpoint column to this environment's function URL.
-- The schedule is inert until an endpoint is configured. The job command contains no token.
select cron.schedule('katralix-institution-recycle-purge','*/15 * * * *',
  'select v3_security.run_institution_recycle_schedule();');
)
);
alter table v3_security.institution_recycle_worker enable row level security;
revoke all on v3_security.institution_recycle_worker from public,anon,authenticated,service_role;
insert into v3_security.institution_recycle_worker values(true, gen_random_uuid()::text||gen_random_uuid()::text);

create function public.verify_institution_recycle_worker(p_secret text)
returns boolean language sql security definer stable set search_path = '' as $$
  select exists(select 1 from v3_security.institution_recycle_worker where secret=p_secret);
$$;
revoke all on function public.verify_institution_recycle_worker(text) from public,anon,authenticated;
grant execute on function public.verify_institution_recycle_worker(text) to service_role;

create function v3_security.sweep_expired_institutions()
returns integer language plpgsql set search_path = '' as $$
declare item record; plan jsonb; purged integer := 0;
begin
  for item in select institution_id from v3_security.recycled_institutions
      where expires_at<=clock_timestamp()
      order by last_purge_attempt_at nulls first, expires_at limit 5
  loop
    begin
      plan := public.preview_institution_deletion(null,item.institution_id);
      perform public.commit_institution_deletion(null,item.institution_id,plan->>'code',plan->'counts',plan->'files');
      purged := purged+1;
    exception when others then
      -- A blocked or changed institution remains in the bin for later inspection and retry.
      update v3_security.recycled_institutions set last_purge_attempt_at=clock_timestamp()
        where institution_id=item.institution_id;
    end;
  end loop;
  return purged;
end;
$$;
revoke all on function v3_security.sweep_expired_institutions() from public,anon,authenticated,service_role;

create function v3_security.run_institution_recycle_schedule()
returns void language plpgsql set search_path = '' as $$
declare worker_secret text;
begin
  perform v3_security.sweep_expired_institutions();
  if exists(select 1 from v3_security.institution_deletions where completed_at is null) then
    select secret into strict worker_secret from v3_security.institution_recycle_worker;
    perform net.http_post(
      url := 'https://mysrxucjmdmsexqxxndi.supabase.co/functions/v1/delete-institution',
      body := '{"action":"scheduled_cleanup"}'::jsonb,
      headers := jsonb_build_object('Content-Type','application/json','X-Katralix-Recycle-Worker',worker_secret),
      timeout_milliseconds := 60000
    );
  end if;
end;
$$;
revoke all on function v3_security.run_institution_recycle_schedule() from public,anon,authenticated,service_role;

-- Install only with the approved release. The job command contains no token.
select cron.schedule('katralix-institution-recycle-purge','*/15 * * * *',
  'select v3_security.run_institution_recycle_schedule();');
