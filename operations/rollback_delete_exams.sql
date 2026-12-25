-- V3 only. Restore the pre-change deletion guard after reviewing live state.
CREATE OR REPLACE FUNCTION public.protect_exam_records()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN

    IF TG_OP = 'DELETE' THEN

        IF OLD.published THEN
            RAISE EXCEPTION
                'Unpublish the examination before deleting it';
        END IF;

        IF EXISTS (
            SELECT 1
            FROM public.exam_sessions
            WHERE test_id = OLD.id
        ) OR EXISTS (
            SELECT 1
            FROM public.attempts
            WHERE test_id = OLD.id
        ) THEN
            RAISE EXCEPTION
                'Examinations with student records cannot be deleted';
        END IF;

        RETURN OLD;

    END IF;

    -- Prevent transfer to another school

    IF NEW.school_id IS DISTINCT FROM OLD.school_id
        OR NEW.id IS DISTINCT FROM OLD.id
    THEN
        RAISE EXCEPTION
            'Examination ownership cannot be changed';
    END IF;

    -- Protect published examinations and examinations
    -- with existing student records

    IF OLD.published OR EXISTS (
        SELECT 1
        FROM public.exam_sessions
        WHERE test_id = OLD.id
    ) OR EXISTS (
        SELECT 1
        FROM public.attempts
        WHERE test_id = OLD.id
    ) THEN

        IF NEW.title IS DISTINCT FROM OLD.title
            OR NEW.slug IS DISTINCT FROM OLD.slug
            OR NEW.school_standard IS DISTINCT FROM OLD.school_standard
            OR NEW.minutes IS DISTINCT FROM OLD.minutes
            OR NEW.marks IS DISTINCT FROM OLD.marks
            OR NEW.negative IS DISTINCT FROM OLD.negative
            OR NEW.start_at IS DISTINCT FROM OLD.start_at
        THEN
            RAISE EXCEPTION
                'Examination details are locked';
        END IF;

    END IF;

    -- Require questions before publishing

    IF NEW.published AND NOT OLD.published THEN

        IF NOT EXISTS (
            SELECT 1
            FROM public.questions
            WHERE test_id = NEW.id
            AND school_id = NEW.school_id
        ) THEN
            RAISE EXCEPTION
                'Add questions before publishing';
        END IF;

        IF NEW.start_at IS NOT NULL
            AND NEW.start_at
                + make_interval(mins => NEW.minutes::integer)
                <= clock_timestamp()
        THEN
            RAISE EXCEPTION
                'The scheduled examination has already ended';
        END IF;

    END IF;

    RETURN NEW;

END;
$function$
;
