create function public.save_batch_exam(p_school uuid, p_test uuid, p_details jsonb, p_batches uuid[])
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  details public.tests;
  saved_id uuid;
begin
  if not (public.is_super_admin() or
      (public.is_active_school_admin() and p_school = public.current_app_school_id()))
      or not exists (select 1 from public.schools
                     where id = p_school and active and institution_type in ('coaching', 'others')) then
    raise exception 'Institution access denied';
  end if;

  if coalesce(cardinality(p_batches), 0) = 0 or
      (select count(*) from public.institution_batches
       where school_id = p_school and id = any(p_batches)) <> cardinality(p_batches) then
    raise exception 'Select distinct batches from this institution';
  end if;

  details := jsonb_populate_record(null::public.tests, p_details);

  if p_test is null then
    insert into public.tests (school_id, published, access_type, instruction_language, tamil_option_labels, instructions_en, instructions_ta, custom_fields, title, slug, exam_category, minutes, marks, negative, start_at)
    values (p_school, false, details.access_type, details.instruction_language, details.tamil_option_labels, details.instructions_en, details.instructions_ta, details.custom_fields, details.title, details.slug, details.exam_category, details.minutes, details.marks, details.negative, details.start_at)
    returning id into saved_id;
  else
    update public.tests
    set access_type = details.access_type,
        instruction_language = details.instruction_language,
        tamil_option_labels = details.tamil_option_labels,
        instructions_en = details.instructions_en,
        instructions_ta = details.instructions_ta,
        custom_fields = details.custom_fields,
        title = details.title,
        slug = details.slug,
        exam_category = details.exam_category,
        minutes = details.minutes,
        marks = details.marks,
        negative = details.negative,
        start_at = details.start_at,
        school_standard = null,
        section = null
    where id = p_test and school_id = p_school and not published and not permanently_closed
    returning id into saved_id;
    if saved_id is null then
      raise exception 'Examination is locked or unavailable';
    end if;
  end if;

  delete from public.exam_batches where school_id = p_school and test_id = saved_id;
  insert into public.exam_batches (school_id, test_id, batch_id)
  select p_school, saved_id, batch_id from unnest(p_batches) as chosen(batch_id);
  return saved_id;
end;
$$;

revoke execute on function public.save_batch_exam(uuid, uuid, jsonb, uuid[]) from public, anon;
grant execute on function public.save_batch_exam(uuid, uuid, jsonb, uuid[]) to authenticated;
