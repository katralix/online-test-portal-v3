create function public.protect_exam_batch_assignments()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  exam public.tests;
begin
  if TG_OP = 'UPDATE' then
    raise exception 'Replace examination batch assignments through the examination editor';
  end if;
  if TG_OP = 'DELETE' then
    select * into exam from public.tests
    where id = old.test_id and school_id = old.school_id for update;
    if not found then
      return old;
    end if;
  else
    select * into strict exam from public.tests
    where id = new.test_id and school_id = new.school_id for update;
  end if;
  if exam.published or exam.permanently_closed
    or exists (select 1 from public.exam_sessions where test_id = exam.id)
    or exists (select 1 from public.attempts where test_id = exam.id) then
    raise exception 'Examination batch assignments are locked';
  end if;
  if TG_OP = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
revoke execute on function public.protect_exam_batch_assignments() from public, anon, authenticated;
create trigger protect_exam_batch_assignments
before insert or update or delete on public.exam_batches
for each row execute function public.protect_exam_batch_assignments();
