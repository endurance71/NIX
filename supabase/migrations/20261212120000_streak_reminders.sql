-- Fail fast instead of queueing behind a long transaction on hot tables (retry the push).
SET lock_timeout = '5s';

-- Streak reminder push ("your streak with X ends at midnight"), 2026-12-12.
--
-- Rule (product decision): one reminder at 20:00 Europe/Warsaw, i.e. 4 h before the streak day
-- ends (the same window as the client's ⌛ at-risk badge). A reminder goes to each side of a pair
-- that has not sent a NiX today, only for streaks of at least 3 days (the length at which the
-- client starts showing a streak), and to at most 3 friends per person (the longest streaks).
-- Users opt out with notification_preferences.streaks_enabled (default on); push-dispatch also
-- honours conversation mutes and blocks, and re-checks the streak right before sending.
--
-- Streak days and "today" use the same definitions as private.friend_streaks_at
-- (20261012120000_friend_streaks.sql). Jobs go through the existing push_notification_jobs
-- pipeline: the statement-level webhook trigger wakes push-dispatch once per enqueue run.

-- 1) Preference -----------------------------------------------------------------------------------

ALTER TABLE public.notification_preferences
  ADD COLUMN IF NOT EXISTS streaks_enabled BOOLEAN NOT NULL DEFAULT TRUE;

COMMENT ON COLUMN public.notification_preferences.streaks_enabled IS
  'Streak reminder push at 20:00 Europe/Warsaw when a streak of 3+ days is about to end.';

-- New overload with the fourth flag. The three-argument version stays for older app builds; its
-- ON CONFLICT does not touch streaks_enabled, so it never resets the user's choice.
CREATE OR REPLACE FUNCTION public.set_notification_preferences(
  p_messages_enabled BOOLEAN,
  p_reactions_enabled BOOLEAN,
  p_friends_enabled BOOLEAN,
  p_streaks_enabled BOOLEAN
)
RETURNS public.notification_preferences
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE result public.notification_preferences;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  INSERT INTO public.notification_preferences(
    user_id, messages_enabled, reactions_enabled, friends_enabled, streaks_enabled, updated_at
  )
  VALUES (
    (SELECT auth.uid()), COALESCE(p_messages_enabled, TRUE), COALESCE(p_reactions_enabled, TRUE),
    COALESCE(p_friends_enabled, TRUE), COALESCE(p_streaks_enabled, TRUE), now()
  )
  ON CONFLICT (user_id) DO UPDATE SET
    messages_enabled = EXCLUDED.messages_enabled,
    reactions_enabled = EXCLUDED.reactions_enabled,
    friends_enabled = EXCLUDED.friends_enabled,
    streaks_enabled = EXCLUDED.streaks_enabled,
    updated_at = now()
  RETURNING * INTO result;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.set_notification_preferences(BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_notification_preferences(BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN)
  TO authenticated, service_role;

-- 2) Push event type ------------------------------------------------------------------------------

ALTER TABLE public.push_notification_jobs
  DROP CONSTRAINT IF EXISTS push_notification_jobs_event_type_check;

ALTER TABLE public.push_notification_jobs
  ADD CONSTRAINT push_notification_jobs_event_type_check
  CHECK (event_type IN (
    'new_nix',
    'friend_request',
    'friend_accepted',
    'new_text_message',
    'message_reaction',
    'capture_attempt',
    'streak_at_risk'
  ));

-- The daily enqueue scans yesterday's complete days across all pairs; the primary key leads with
-- the pair, so give that scan its own small partial index.
CREATE INDEX IF NOT EXISTS idx_nix_daily_exchanges_complete_by_day
  ON public.nix_daily_exchanges (day)
  WHERE low_nix_count > 0 AND high_nix_count > 0;

-- 3) Streak length of one pair -------------------------------------------------------------------
-- Consecutive complete days (a NiX both ways) ending exactly on p_through; 0 when p_through itself
-- is not complete. Same gaps-and-islands idea as private.friend_streaks_at, bounded to one pair and
-- served by idx_nix_daily_exchanges_complete_days. Only called from the SECURITY DEFINER functions
-- below, so it runs with their privileges and is not granted to any client role.

CREATE OR REPLACE FUNCTION private.pair_streak_days(p_low UUID, p_high UUID, p_through DATE)
RETURNS INTEGER
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT count(*)::INTEGER
    FROM (
      SELECT
        e.day,
        e.day + (row_number() OVER (ORDER BY e.day DESC))::INTEGER AS grp
      FROM public.nix_daily_exchanges e
      WHERE e.user_low = p_low
        AND e.user_high = p_high
        AND e.low_nix_count > 0
        AND e.high_nix_count > 0
        AND e.day <= p_through
    ) z
    WHERE z.grp = p_through + 1
  ), 0);
$$;

COMMENT ON FUNCTION private.pair_streak_days(UUID, UUID, DATE) IS
  'Streak length (consecutive complete Europe/Warsaw days) of an ordered pair ending on p_through; 0 if that day is incomplete.';

REVOKE ALL ON FUNCTION private.pair_streak_days(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;

-- 4) Enqueue reminders ----------------------------------------------------------------------------
-- Called hourly by pg_cron; does work only during the 20:00 Europe/Warsaw hour (handles DST).
-- p_now is a parameter so tests can pin the clock. Returns the number of jobs inserted.

CREATE OR REPLACE FUNCTION private.enqueue_streak_reminders(p_now TIMESTAMPTZ DEFAULT now())
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_local TIMESTAMP := p_now AT TIME ZONE 'Europe/Warsaw';
  v_today DATE := (p_now AT TIME ZONE 'Europe/Warsaw')::DATE;
  v_inserted INTEGER := 0;
BEGIN
  IF extract(hour FROM v_local) <> 20 THEN
    RETURN 0;
  END IF;

  WITH alive AS (
    -- Pairs whose streak is still alive (yesterday complete) but today is not complete yet.
    SELECT
      y.user_low,
      y.user_high,
      COALESCE(t.low_nix_count, 0) > 0 AS low_sent_today,
      COALESCE(t.high_nix_count, 0) > 0 AS high_sent_today
    FROM public.nix_daily_exchanges y
    LEFT JOIN public.nix_daily_exchanges t
      ON t.user_low = y.user_low AND t.user_high = y.user_high AND t.day = v_today
    WHERE y.day = v_today - 1
      AND y.low_nix_count > 0
      AND y.high_nix_count > 0
      AND NOT (COALESCE(t.low_nix_count, 0) > 0 AND COALESCE(t.high_nix_count, 0) > 0)
  ),
  streaks AS (
    SELECT
      a.*,
      private.pair_streak_days(a.user_low, a.user_high, v_today - 1) AS streak_days,
      (
        SELECT f.id
        FROM public.friendships f
        WHERE f.status = 'accepted'
          AND (
            (f.user_id = a.user_low AND f.friend_id = a.user_high)
            OR (f.user_id = a.user_high AND f.friend_id = a.user_low)
          )
        ORDER BY f.created_at NULLS LAST, f.id
        LIMIT 1
      ) AS friendship_id
    FROM alive a
  ),
  eligible AS (
    SELECT s.*
    FROM streaks s
    WHERE s.streak_days >= 3
      AND s.friendship_id IS NOT NULL
      AND NOT private.is_pair_blocked(s.user_low, s.user_high)
      AND NOT private.is_account_restricted(s.user_low)
      AND NOT private.is_account_restricted(s.user_high)
  ),
  recipients AS (
    -- Each side that has not sent a NiX today is reminded about the other side.
    SELECT e.user_low AS recipient_id, e.user_high AS peer_id, e.friendship_id, e.streak_days
    FROM eligible e
    WHERE NOT e.low_sent_today
    UNION ALL
    SELECT e.user_high, e.user_low, e.friendship_id, e.streak_days
    FROM eligible e
    WHERE NOT e.high_sent_today
  ),
  ranked AS (
    SELECT
      r.*,
      row_number() OVER (
        PARTITION BY r.recipient_id
        ORDER BY r.streak_days DESC, r.peer_id
      ) AS rank_for_recipient
    FROM recipients r
  ),
  inserted AS (
    INSERT INTO public.push_notification_jobs(event_type, event_key, recipient_id, actor_id, entity_id)
    SELECT
      'streak_at_risk',
      'streak_at_risk:' || v_today::TEXT || ':' || r.recipient_id::TEXT || ':' || r.peer_id::TEXT,
      r.recipient_id,
      r.peer_id,
      r.friendship_id
    FROM ranked r
    WHERE r.rank_for_recipient <= 3
    ON CONFLICT (event_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::INTEGER INTO v_inserted FROM inserted;

  RETURN v_inserted;
END;
$$;

COMMENT ON FUNCTION private.enqueue_streak_reminders(TIMESTAMPTZ) IS
  'pg_cron (hourly): during the 20:00 Europe/Warsaw hour, enqueues streak_at_risk push jobs for 3+ day streaks not yet kept today (max 3 per recipient). Idempotent per day via event_key.';

REVOKE ALL ON FUNCTION private.enqueue_streak_reminders(TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;

-- 5) Send-time check for push-dispatch ------------------------------------------------------------
-- Returns the streak length when the reminder for (recipient, peer, day) is still due, else 0:
-- the day is still today, the recipient has not sent a NiX today, today is not complete, the
-- friendship is accepted and not blocked, and the streak (through yesterday) is 3+ days.

CREATE OR REPLACE FUNCTION public.get_streak_reminder_status(
  p_recipient_id UUID,
  p_peer_id UUID,
  p_day DATE
)
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'Europe/Warsaw')::DATE;
  v_low UUID := LEAST(p_recipient_id, p_peer_id);
  v_high UUID := GREATEST(p_recipient_id, p_peer_id);
  v_low_count INTEGER := 0;
  v_high_count INTEGER := 0;
  v_days INTEGER;
BEGIN
  IF p_recipient_id IS NULL OR p_peer_id IS NULL OR p_recipient_id = p_peer_id
     OR p_day IS DISTINCT FROM v_today THEN
    RETURN 0;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.friendships f
    WHERE f.status = 'accepted'
      AND (
        (f.user_id = p_recipient_id AND f.friend_id = p_peer_id)
        OR (f.user_id = p_peer_id AND f.friend_id = p_recipient_id)
      )
  ) OR private.is_pair_blocked(p_recipient_id, p_peer_id) THEN
    RETURN 0;
  END IF;

  SELECT e.low_nix_count, e.high_nix_count
  INTO v_low_count, v_high_count
  FROM public.nix_daily_exchanges e
  WHERE e.user_low = v_low AND e.user_high = v_high AND e.day = v_today;

  IF COALESCE(CASE WHEN p_recipient_id = v_low THEN v_low_count ELSE v_high_count END, 0) > 0 THEN
    RETURN 0;
  END IF;

  v_days := private.pair_streak_days(v_low, v_high, v_today - 1);
  RETURN CASE WHEN v_days >= 3 THEN v_days ELSE 0 END;
END;
$$;

COMMENT ON FUNCTION public.get_streak_reminder_status(UUID, UUID, DATE) IS
  'push-dispatch only: streak length if the streak_at_risk reminder for (recipient, peer, day) is still due, else 0.';

REVOKE ALL ON FUNCTION public.get_streak_reminder_status(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_streak_reminder_status(UUID, UUID, DATE) TO service_role;

-- 6) Schedule -------------------------------------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'enqueue-streak-reminders';
    PERFORM cron.schedule('enqueue-streak-reminders', '0 * * * *',
      'SELECT private.enqueue_streak_reminders();');
  END IF;
END;
$$;
