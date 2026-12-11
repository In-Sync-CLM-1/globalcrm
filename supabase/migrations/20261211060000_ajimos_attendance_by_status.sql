-- Applies to organisation: Ajimos only (owner, 11 Dec 2026).
-- Attendance report: each day with the time spent in each status. Runs with the reader's own access.
CREATE FUNCTION public.ajimos_attendance_by_status(_from date, _to date)
RETURNS TABLE(user_id uuid, date date, sign_in_time timestamptz, sign_out_time timestamptz, online_secs int, manual_secs int, meeting_secs int,
  break_secs int, counted_secs int, result text, regularized boolean, no_sign_off boolean, has_hours boolean)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH d AS (SELECT * FROM ajimos_attendance(_from, _to)), l AS (
    SELECT s.record_id, s.status, sum(extract(epoch FROM coalesce(s.ended_at, CASE WHEN d.result = 'in_progress' THEN now() END) - s.started_at)) AS secs
    FROM attendance_status_log s JOIN d ON d.record_id = s.record_id GROUP BY s.record_id, s.status
  )
  SELECT d.user_id, d.date, d.sign_in_time, d.sign_out_time,
         coalesce((SELECT floor(l.secs) FROM l WHERE l.record_id = d.record_id AND l.status = 'online'), 0)::int,
         coalesce((SELECT floor(l.secs) FROM l WHERE l.record_id = d.record_id AND l.status = 'manual_calling'), 0)::int,
         coalesce((SELECT floor(l.secs) FROM l WHERE l.record_id = d.record_id AND l.status = 'meeting'), 0)::int,
         d.break_secs, d.counted_secs, d.result, d.regularized, d.no_sign_off, d.has_hours
  FROM d ORDER BY d.date DESC, d.name
$$;
REVOKE ALL ON FUNCTION public.ajimos_attendance_by_status(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ajimos_attendance_by_status(date, date) TO authenticated;
