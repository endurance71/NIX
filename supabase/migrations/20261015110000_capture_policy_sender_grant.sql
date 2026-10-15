-- Screenshot and save permission is granted by the sender, not the receiver.
--
-- Friend detail stores "Screenshot and save — screenshots and saving your messages by this
-- person" as the sender's row `(owner_user_id = me, friend_user_id = friend)`. The viewer's RPC
-- read the receiver's own row `(owner_user_id = viewer, friend_user_id = sender)` instead, so a
-- sender's "allow" was never honoured (the viewer kept capture protection on and iOS screen
-- recordings showed the NiX as black), while a receiver could grant themselves capture of
-- anyone's NiXes. The RPC now answers "did this sender allow me?".
--
-- SECURITY DEFINER stays: the receiver cannot select the sender's row through RLS.

CREATE OR REPLACE FUNCTION public.get_capture_policy_for_sender(sender_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    (
      SELECT prefs.capture_policy
      FROM public.nix_capture_prefs AS prefs
      WHERE prefs.owner_user_id = sender_id
        AND prefs.friend_user_id = (SELECT auth.uid())
      LIMIT 1
    ),
    'deny'
  );
$$;

REVOKE ALL ON FUNCTION public.get_capture_policy_for_sender(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_capture_policy_for_sender(UUID) TO authenticated, service_role;
