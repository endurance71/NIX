BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(22);

-- Fixtures ------------------------------------------------------------------
-- e6..01 = A (the busy one). Pinned "today" for the enqueue = 2026-11-20 (Europe/Warsaw).
--   A-B 5-day streak, nobody sent today        -> A and B are reminded (B loses A to the cap)
--   A-C 2-day streak                            -> too short
--   A-D 4-day streak, A already sent today      -> only D is reminded
--   A-E 3-day streak, blocked                   -> nothing
--   A-F 3-day streak, friendship only pending   -> nothing
--   A-G 3-day streak, G banned                  -> nothing
--   A-H 6, A-I 7, A-J 8 days                    -> A gets J, I, H (cap 3); H, I, J get A
--   A-K streak already complete today           -> nothing
--   A-L last complete day 2 days ago (broken)   -> nothing
-- e6..0d (M) + e6..0e (N): real-clock pair for get_streak_reminder_status.
INSERT INTO auth.users(
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
SELECT
  ('e6000000-0000-4000-8000-0000000000' || u.suffix)::UUID, '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'reminder-' || u.suffix || '@example.invalid', 'x', now(), '{}', '{}',
  now(), now()
FROM (VALUES ('01'), ('02'), ('03'), ('04'), ('05'), ('06'), ('07'), ('08'), ('09'), ('0a'), ('0b'),
  ('0c'), ('0d'), ('0e')) AS u(suffix);

INSERT INTO public.age_attestations(user_id, minimum_age, policy_version)
SELECT id, 16, '2026-07-15'
FROM public.profiles
WHERE id::TEXT LIKE 'e6000000-0000-4000-8000-0000000000__'
ON CONFLICT (user_id) DO NOTHING;

CREATE TEMP TABLE ids(name TEXT PRIMARY KEY, id UUID NOT NULL);
INSERT INTO ids(name, id)
SELECT v.name, ('e6000000-0000-4000-8000-0000000000' || v.suffix)::UUID
FROM (VALUES ('A', '01'), ('B', '02'), ('C', '03'), ('D', '04'), ('E', '05'), ('F', '06'), ('G', '07'),
  ('H', '08'), ('I', '09'), ('J', '0a'), ('K', '0b'), ('L', '0c'), ('M', '0d'), ('N', '0e')) AS v(name, suffix);

INSERT INTO public.friendships(user_id, friend_id, status)
SELECT (SELECT id FROM ids WHERE name = 'A'), i.id, CASE WHEN i.name = 'F' THEN 'pending' ELSE 'accepted' END
FROM ids i
WHERE i.name IN ('B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L');

INSERT INTO public.friendships(user_id, friend_id, status)
VALUES ((SELECT id FROM ids WHERE name = 'N'), (SELECT id FROM ids WHERE name = 'M'), 'accepted');

INSERT INTO public.user_blocks(blocker_id, blocked_id)
VALUES ((SELECT id FROM ids WHERE name = 'E'), (SELECT id FROM ids WHERE name = 'A'));

INSERT INTO moderation.account_actions(target_user_id, action, reason)
VALUES ((SELECT id FROM ids WHERE name = 'G'), 'ban', 'streak reminders test ban');

-- Complete days (a NiX both ways) for A + peer, ending on 2026-11-19 unless noted.
-- A (…01) is always user_low.
INSERT INTO public.nix_daily_exchanges(user_low, user_high, day, low_nix_count, high_nix_count, message_count)
SELECT (SELECT id FROM ids WHERE name = 'A'), p.id, d.day, 1, 1, 0
FROM (VALUES ('B', 5), ('C', 2), ('D', 4), ('E', 3), ('F', 3), ('G', 3), ('H', 6), ('I', 7), ('J', 8),
  ('K', 3)) AS s(name, days)
JOIN ids p ON p.name = s.name
CROSS JOIN LATERAL (
  SELECT (DATE '2026-11-19' - g)::DATE AS day FROM generate_series(0, s.days - 1) AS g
) d;

-- A-L: complete 15-18 Nov, nothing on the 19th -> broken by "today" (20th).
INSERT INTO public.nix_daily_exchanges(user_low, user_high, day, low_nix_count, high_nix_count, message_count)
SELECT (SELECT id FROM ids WHERE name = 'A'), (SELECT id FROM ids WHERE name = 'L'), d::DATE, 1, 1, 0
FROM generate_series(DATE '2026-11-15', DATE '2026-11-18', INTERVAL '1 day') AS d;

-- Today (20 Nov): A already sent to D; A-K complete; B sent nothing yet.
INSERT INTO public.nix_daily_exchanges(user_low, user_high, day, low_nix_count, high_nix_count, message_count)
VALUES
  ((SELECT id FROM ids WHERE name = 'A'), (SELECT id FROM ids WHERE name = 'D'), DATE '2026-11-20', 1, 0, 0),
  ((SELECT id FROM ids WHERE name = 'A'), (SELECT id FROM ids WHERE name = 'K'), DATE '2026-11-20', 2, 1, 0),
  ((SELECT id FROM ids WHERE name = 'A'), (SELECT id FROM ids WHERE name = 'B'), DATE '2026-11-20', 0, 0, 3);

CREATE TEMP VIEW reminder_jobs AS
SELECT r.name AS recipient, a.name AS actor, j.entity_id, j.event_key, j.status
FROM public.push_notification_jobs j
JOIN ids r ON r.id = j.recipient_id
JOIN ids a ON a.id = j.actor_id
WHERE j.event_type = 'streak_at_risk';

-- Contract ------------------------------------------------------------------
SELECT has_column('public', 'notification_preferences', 'streaks_enabled', 'streaks_enabled exists');
SELECT col_default_is(
  'public', 'notification_preferences', 'streaks_enabled', 'true', 'streak reminders default on'
);
SELECT ok(
  NOT has_function_privilege('authenticated', 'private.enqueue_streak_reminders(timestamptz)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'private.enqueue_streak_reminders(timestamptz)', 'EXECUTE'),
  'clients cannot enqueue reminders'
);
SELECT ok(
  has_function_privilege('service_role', 'public.get_streak_reminder_status(uuid,uuid,date)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.get_streak_reminder_status(uuid,uuid,date)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.get_streak_reminder_status(uuid,uuid,date)', 'EXECUTE'),
  'get_streak_reminder_status is for service_role only'
);
SELECT ok(
  NOT has_function_privilege('authenticated', 'private.pair_streak_days(uuid,uuid,date)', 'EXECUTE'),
  'pair_streak_days is internal'
);

-- Streak length helper --------------------------------------------------------
SELECT is(
  private.pair_streak_days((SELECT id FROM ids WHERE name = 'A'), (SELECT id FROM ids WHERE name = 'J'), DATE '2026-11-19'),
  8,
  'pair_streak_days counts the run ending on the given day'
);
SELECT is(
  private.pair_streak_days((SELECT id FROM ids WHERE name = 'A'), (SELECT id FROM ids WHERE name = 'L'), DATE '2026-11-19'),
  0,
  'pair_streak_days is 0 when the given day is incomplete'
);

-- Enqueue outside the 20:00 hour does nothing ------------------------------------
SELECT is(
  private.enqueue_streak_reminders(TIMESTAMP '2026-11-20 19:59' AT TIME ZONE 'Europe/Warsaw'),
  0,
  '19:59 Warsaw enqueues nothing'
);
SELECT is(
  private.enqueue_streak_reminders(TIMESTAMP '2026-11-20 21:00' AT TIME ZONE 'Europe/Warsaw'),
  0,
  '21:00 Warsaw enqueues nothing'
);

-- Enqueue at 20:00 Warsaw ---------------------------------------------------------
SELECT is(
  private.enqueue_streak_reminders(TIMESTAMP '2026-11-20 20:00' AT TIME ZONE 'Europe/Warsaw'),
  8,
  '20:00 Warsaw enqueues 8 reminders'
);
SELECT set_eq(
  $$SELECT actor FROM reminder_jobs WHERE recipient = 'A'$$,
  ARRAY['J', 'I', 'H'],
  'A is reminded about the 3 longest streaks only'
);
SELECT set_eq(
  $$SELECT recipient FROM reminder_jobs WHERE actor = 'A'$$,
  ARRAY['B', 'D', 'H', 'I', 'J'],
  'every peer who has not sent today is reminded about A'
);
SELECT is_empty(
  $$SELECT 1 FROM reminder_jobs WHERE 'C' IN (recipient, actor) OR 'E' IN (recipient, actor)
      OR 'F' IN (recipient, actor) OR 'G' IN (recipient, actor) OR 'K' IN (recipient, actor)
      OR 'L' IN (recipient, actor)$$,
  'short, blocked, pending, banned, complete and broken streaks are skipped'
);
SELECT is_empty(
  $$SELECT 1 FROM reminder_jobs WHERE recipient = 'A' AND actor = 'D'$$,
  'the side that already sent today is not reminded'
);
SELECT is(
  (SELECT entity_id FROM reminder_jobs WHERE recipient = 'B' AND actor = 'A'),
  (SELECT f.id FROM public.friendships f
   WHERE f.user_id = (SELECT id FROM ids WHERE name = 'A') AND f.friend_id = (SELECT id FROM ids WHERE name = 'B')),
  'entity_id is the friendship'
);
SELECT is(
  (SELECT event_key FROM reminder_jobs WHERE recipient = 'B' AND actor = 'A'),
  'streak_at_risk:2026-11-20:' || (SELECT id FROM ids WHERE name = 'B') || ':' || (SELECT id FROM ids WHERE name = 'A'),
  'event_key is streak_at_risk:{day}:{recipient}:{peer}'
);
SELECT is(
  private.enqueue_streak_reminders(TIMESTAMP '2026-11-20 20:30' AT TIME ZONE 'Europe/Warsaw'),
  0,
  'a second run in the same hour does not duplicate jobs'
);

-- Send-time check (real clock) -----------------------------------------------------
CREATE TEMP TABLE real_today AS SELECT (now() AT TIME ZONE 'Europe/Warsaw')::DATE AS day;

INSERT INTO public.nix_daily_exchanges(user_low, user_high, day, low_nix_count, high_nix_count, message_count)
SELECT (SELECT id FROM ids WHERE name = 'M'), (SELECT id FROM ids WHERE name = 'N'),
  (SELECT day FROM real_today) - g, 1, 1, 0
FROM generate_series(1, 3) AS g;

SELECT is(
  public.get_streak_reminder_status(
    (SELECT id FROM ids WHERE name = 'M'), (SELECT id FROM ids WHERE name = 'N'), (SELECT day FROM real_today)
  ),
  3,
  'status returns the streak length while the reminder is due'
);
SELECT is(
  public.get_streak_reminder_status(
    (SELECT id FROM ids WHERE name = 'M'), (SELECT id FROM ids WHERE name = 'N'), (SELECT day FROM real_today) - 1
  ),
  0,
  'a reminder from another day is stale'
);

INSERT INTO public.nix_daily_exchanges(user_low, user_high, day, low_nix_count, high_nix_count, message_count)
VALUES ((SELECT id FROM ids WHERE name = 'M'), (SELECT id FROM ids WHERE name = 'N'), (SELECT day FROM real_today), 1, 0, 0);

SELECT is(
  public.get_streak_reminder_status(
    (SELECT id FROM ids WHERE name = 'M'), (SELECT id FROM ids WHERE name = 'N'), (SELECT day FROM real_today)
  ),
  0,
  'after sending a NiX today the reminder is stale'
);
SELECT is(
  public.get_streak_reminder_status(
    (SELECT id FROM ids WHERE name = 'N'), (SELECT id FROM ids WHERE name = 'M'), (SELECT day FROM real_today)
  ),
  3,
  'the other side is still due'
);

-- Preferences: the 4-argument RPC sets the flag, the 3-argument one keeps it -------
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"e6000000-0000-4000-8000-000000000001","role":"authenticated"}',
  TRUE
);
SELECT public.set_notification_preferences(TRUE, TRUE, TRUE, FALSE);
SELECT public.set_notification_preferences(TRUE, FALSE, TRUE);
SELECT is(
  (SELECT streaks_enabled FROM public.notification_preferences
   WHERE user_id = 'e6000000-0000-4000-8000-000000000001'),
  FALSE,
  'the older 3-argument RPC does not reset streaks_enabled'
);
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
