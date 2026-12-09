create function public.institution_attempt_batches(p_school uuid)
returns table(attempt_id uuid, batch_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id, s.batch_id
  from public.attempts a
  join public.exam_sessions e on e.id = a.exam_session_id
    and e.school_id = a.school_id and e.test_id = a.test_id
  join public.student_accounts sa on sa.user_id = e.verified_student_user_id
  join public.students s on s.id = sa.student_record_id and s.school_id = a.school_id
  join public.schools i on i.id = a.school_id
  where a.school_id = p_school and a.submitted_at is not null
    and s.batch_id is not null and i.institution_type in ('coaching', 'others')
    and (public.is_super_admin() or
         (public.is_active_school_admin() and p_school = public.current_app_school_id()));
$$;
revoke execute on function public.institution_attempt_batches(uuid) from public, anon;
grant execute on function public.institution_attempt_batches(uuid) to authenticated;
