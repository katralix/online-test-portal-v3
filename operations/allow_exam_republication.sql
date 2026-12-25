-- Katralix Original V3 only. Review and test on an isolated environment before
-- applying to production. Existing tests, questions and attempts are not updated.
--
-- Keep the permanent flag for unpublished exams with records, which preserves
-- existing content and batch locks. Clear it only when an authorised caller
-- republishes. Other triggers continue enforcing school scope, question and
-- schedule validation, and immutability of exam settings and records.
CREATE OR REPLACE FUNCTION public.guard_permanent_exam_closure()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
    has_records boolean;
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.permanently_closed := false;
        RETURN NEW;
    END IF;

    SELECT EXISTS (SELECT 1 FROM public.exam_sessions WHERE test_id = OLD.id)
        OR EXISTS (SELECT 1 FROM public.attempts WHERE test_id = OLD.id)
    INTO has_records;

    IF NEW.published AND NOT OLD.published THEN
        NEW.permanently_closed := false;
    ELSIF OLD.permanently_closed OR (NOT NEW.published AND has_records) THEN
        NEW.permanently_closed := true;
    ELSE
        NEW.permanently_closed := false;
    END IF;
    RETURN NEW;
END;
$function$;
