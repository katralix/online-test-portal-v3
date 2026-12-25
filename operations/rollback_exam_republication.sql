-- Original V3 production definition observed 25 December 2026; review before use.
-- Restoring re-enables permanent closure for future unpublishes.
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

    SELECT (
        EXISTS (
            SELECT 1
            FROM public.exam_sessions
            WHERE test_id = OLD.id
        )
        OR EXISTS (
            SELECT 1
            FROM public.attempts
            WHERE test_id = OLD.id
        )
    )
    INTO has_records;

    -- A permanent closure cannot be reversed
    IF OLD.permanently_closed THEN

        NEW.permanently_closed := true;

        IF NEW.published AND NOT OLD.published THEN
            RAISE EXCEPTION
            'This examination is permanently closed and cannot be republished.';
        END IF;

    ELSE

        -- Prevent reopening a closed exam
        -- that already has student records
        IF NOT OLD.published
            AND NEW.published
            AND has_records
        THEN
            RAISE EXCEPTION
            'Completed examinations cannot be reopened.';
        END IF;

        -- Permanently lock exams when unpublished
        IF NOT NEW.published AND has_records THEN
            NEW.permanently_closed := true;
        ELSE
            NEW.permanently_closed := false;
        END IF;

    END IF;

    RETURN NEW;

END;
$function$


