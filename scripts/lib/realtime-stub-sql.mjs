/**
 * Realtime objects for the isolated migration harnesses.
 *
 * In a Supabase project the Realtime service creates `realtime.messages`,
 * `realtime.topic()` and `realtime.send()` with its own migrations. The bare
 * `supabase/postgres` image used in CI only has an empty `realtime` schema, so
 * migrations from 20261011120000 on (private broadcast policies and triggers)
 * fail with "relation realtime.messages does not exist".
 *
 * This mirrors the parts the NiX migrations and pgTAP tests rely on:
 * - `realtime.messages` owned by `supabase_realtime_admin`, RLS enabled, with
 *   the table privileges Supabase grants (access is decided by RLS policies);
 * - `realtime.topic()` reading the `realtime.topic` setting the server sets
 *   when a client joins a channel;
 * - `realtime.send()` inserting a broadcast row and never raising, like the
 *   real function.
 *
 * Differences from production, on purpose: the table is not partitioned by
 * `inserted_at`, and nothing delivers the rows to clients.
 *
 * Run it as `supabase_admin` (the `realtime` schema owner) before migrations.
 */
export const REALTIME_STUB_SQL = `
DO $$ BEGIN CREATE ROLE supabase_realtime_admin NOLOGIN NOINHERIT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
GRANT supabase_realtime_admin TO postgres;

CREATE SCHEMA IF NOT EXISTS realtime;
GRANT USAGE ON SCHEMA realtime TO postgres, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS realtime.messages (
  topic text NOT NULL,
  extension text NOT NULL,
  payload jsonb,
  event text,
  private boolean DEFAULT false,
  updated_at timestamp without time zone NOT NULL DEFAULT now(),
  inserted_at timestamp without time zone NOT NULL DEFAULT now(),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  PRIMARY KEY (id, inserted_at)
);
ALTER TABLE realtime.messages OWNER TO supabase_realtime_admin;
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON realtime.messages TO anon, authenticated;
GRANT ALL ON realtime.messages TO postgres, service_role;

CREATE OR REPLACE FUNCTION realtime.topic()
RETURNS text
LANGUAGE sql
STABLE
AS $fn$
  SELECT nullif(current_setting('realtime.topic', true), '')::text;
$fn$;
ALTER FUNCTION realtime.topic() OWNER TO supabase_realtime_admin;
GRANT EXECUTE ON FUNCTION realtime.topic() TO postgres, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean DEFAULT true)
RETURNS void
LANGUAGE plpgsql
AS $fn$
BEGIN
  BEGIN
    INSERT INTO realtime.messages (payload, event, topic, private, extension)
    VALUES (payload, event, topic, private, 'broadcast');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'ErrorSendingBroadcastMessage: %', SQLERRM;
  END;
END;
$fn$;
ALTER FUNCTION realtime.send(jsonb, text, text, boolean) OWNER TO supabase_realtime_admin;
GRANT EXECUTE ON FUNCTION realtime.send(jsonb, text, text, boolean) TO postgres, anon, authenticated, service_role;
`;
