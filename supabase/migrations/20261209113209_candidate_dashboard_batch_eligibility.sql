-- Preserve school class/section checks while enforcing batch membership for
-- coaching and other institutions. Public and legacy visibility is unchanged.
create or replace function public.candidate_dashboard_batch2(p_user_id uuid)
returns jsonb
language sql
stable
set search_path = 'pg_catalog', 'public'
as $$
  select c || jsonb_build_object(
    'exams',
    coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'title', t.title,
          'slug', t.slug,
          'school_code', s.code,
          'access_type', t.access_type,
          'status', case
            when exists (
              select 1 from public.exam_sessions e
              where e.test_id = t.id
                and (e.verified_student_user_id = p_user_id or
                     e.verified_public_user_id = p_user_id)
                and e.status <> 'in_progress'
            ) then 'completed'
            when t.start_at > now() then 'waiting'
            when t.start_at + make_interval(mins => t.minutes::int) <= now() then 'closed'
            else 'open'
          end
        )
        order by t.start_at nulls last, t.title
      )
      from public.tests t
      join public.schools s on s.id = t.school_id
      where t.published
        and s.active
        and (
          t.access_type = 'public'
          or (
            t.access_type = 'private'
            and c->>'account_type' = 'institutional'
            and c->>'school_id' = s.id::text
            and exists (
              select 1
              from public.student_accounts a
              join public.students st on st.id = a.student_record_id
              where a.user_id = p_user_id
                and a.active
                and st.active
                and st.school_id = t.school_id
                and (
                  (
                    s.institution_type = 'school'
                    and (
                      btrim(regexp_replace(regexp_replace(lower(btrim(coalesce(t.school_standard,''))), '^class\\s*', ''), '(st|nd|rd|th)?\\s*(standard|std)?$', '')) = ''
                      or btrim(regexp_replace(regexp_replace(lower(btrim(coalesce(t.school_standard,''))), '^class\\s*', ''), '(st|nd|rd|th)?\\s*(standard|std)?$', '')) =
                         btrim(regexp_replace(regexp_replace(lower(btrim(coalesce(st.school_standard,''))), '^class\\s*', ''), '(st|nd|rd|th)?\\s*(standard|std)?$', ''))
                    )
                    and (
                      coalesce(btrim(t.section), '') = ''
                      or upper(btrim(t.section)) = upper(btrim(st.section))
                    )
                  )
                  or (
                    s.institution_type in ('coaching', 'others')
                    and st.batch_id is not null
                    and exists (
                      select 1 from public.exam_batches eb
                      where eb.school_id = t.school_id
                        and eb.test_id = t.id
                        and eb.batch_id = st.batch_id
                    )
                  )
                )
            )
          )
        )
    ), '[]'::jsonb)
  )
  from (select public.candidate_identity_v3(p_user_id) as c) x
  where c is not null;
$$;
