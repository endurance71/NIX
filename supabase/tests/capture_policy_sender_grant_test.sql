BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(6);

-- Fixtures ------------------------------------------------------------------
-- ca..01 sender, ca..02 receiver, ca..03 another sender.
INSERT INTO auth.users(
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
SELECT
  u.id::UUID, '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', u.email, 'x', now(), '{}', '{}', now(), now()
FROM (VALUES
  ('ca000000-0000-4000-8000-000000000001', 'capture-sender@example.invalid'),
  ('ca000000-0000-4000-8000-000000000002', 'capture-receiver@example.invalid'),
  ('ca000000-0000-4000-8000-000000000003', 'capture-other@example.invalid')
) AS u(id, email);

-- The sender allows the receiver (Friend detail on the sender's phone).
-- The receiver allows the other sender: that is about the receiver's own NiXes, not theirs.
INSERT INTO public.nix_capture_prefs(owner_user_id, friend_user_id, capture_policy)
VALUES
  ('ca000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000002', 'allow'),
  ('ca000000-0000-4000-8000-000000000002', 'ca000000-0000-4000-8000-000000000003', 'allow');

SELECT ok(
  (SELECT proconfig @> ARRAY['search_path=""'] FROM pg_proc
   WHERE oid = 'public.get_capture_policy_for_sender(uuid)'::regprocedure),
  'get_capture_policy_for_sender pins an empty search_path'
);

-- Receiver opens NiXes ------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"ca000000-0000-4000-8000-000000000002","role":"authenticated"}', TRUE);

SELECT is(
  public.get_capture_policy_for_sender('ca000000-0000-4000-8000-000000000001'),
  'allow',
  'the sender''s allow reaches the receiver''s viewer'
);
SELECT is(
  public.get_capture_policy_for_sender('ca000000-0000-4000-8000-000000000003'),
  'deny',
  'the receiver cannot grant themselves capture of another sender''s NiXes'
);

-- The sender switches it off again.
RESET ROLE;
UPDATE public.nix_capture_prefs SET capture_policy = 'deny'
WHERE owner_user_id = 'ca000000-0000-4000-8000-000000000001'
  AND friend_user_id = 'ca000000-0000-4000-8000-000000000002';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"ca000000-0000-4000-8000-000000000002","role":"authenticated"}', TRUE);

SELECT is(
  public.get_capture_policy_for_sender('ca000000-0000-4000-8000-000000000001'),
  'deny',
  'the sender''s deny reaches the receiver''s viewer'
);

-- Other sender opens the receiver's NiXes ------------------------------------
SELECT set_config('request.jwt.claims', '{"sub":"ca000000-0000-4000-8000-000000000003","role":"authenticated"}', TRUE);

SELECT is(
  public.get_capture_policy_for_sender('ca000000-0000-4000-8000-000000000002'),
  'allow',
  'the receiver''s allow applies to their own NiXes viewed by that friend'
);
SELECT is(
  public.get_capture_policy_for_sender('ca000000-0000-4000-8000-000000000001'),
  'deny',
  'no row means deny'
);

RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
