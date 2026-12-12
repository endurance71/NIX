import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';
import { json } from '../_shared/http.ts';
import {
  EXPO_PUSH_SEND_URL,
  expoHeaders,
  pushCopy,
  formatPushActorLabel,
  retryAt,
  pushTtlSeconds,
  cappedPushBadge,
  isConversationMuteActive,
  isPushCategoryEnabled,
  streakReminderDay,
  type PushDevice,
  type PushJob,
} from '../_shared/push.ts';
import { hasServiceRoleBearer } from '../_shared/service-auth.ts';

const REPLYABLE_EVENTS = new Set(['new_text_message', 'new_nix']);
const COMMUNICATION_EVENTS = new Set(['new_text_message', 'new_nix', 'message_reaction']);
const AVATAR_URL_TTL_SECONDS = 30 * 60;

// deno-lint-ignore no-explicit-any
async function signedAvatarUrl(client: any, storagePath: string | null | undefined): Promise<string | null> {
  const path = storagePath?.trim().replace(/^\/?avatars\//, '');
  if (!path) return null;
  const { data, error } = await client.storage.from('avatars').createSignedUrl(path, AVATAR_URL_TTL_SECONDS);
  return error ? null : data?.signedUrl ?? null;
}

type ExpoTicket = { status: 'ok'; id: string } | { status: 'error'; details?: { error?: string } };

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const expoAccessToken = Deno.env.get('EXPO_ACCESS_TOKEN');
  if (!supabaseUrl || !serviceRoleKey || !expoAccessToken) return json({ error: 'Server is not configured' }, 500);
  if (!hasServiceRoleBearer(req, serviceRoleKey)) return json({ error: 'Unauthorized' }, 401);

  const client = createClient(supabaseUrl, serviceRoleKey);
  const { data, error } = await client.rpc('claim_push_notification_jobs', { p_limit: 10 });
  if (error) return json({ error: 'Could not claim push jobs' }, 500);
  const jobs = (data ?? []) as PushJob[];
  const metrics = { skippedNoDevice: 0, ticketed: 0 };

  const markJob = async (job: PushJob, status: 'dispatched' | 'skipped' | 'failed', lastError: string | null) => {
    await client.from('push_notification_jobs').update({
      status,
      last_error: lastError,
      locked_at: null,
      next_attempt_at: status === 'failed' ? retryAt(job.attempts) : new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).eq('id', job.id);
  };

  /**
   * Whether the event still exists as described by the job. For reactions it
   * also returns the validated emoji, and for streak reminders the streak
   * length, so the send path does not re-read the rows.
   */
  const checkCurrent = async (
    job: PushJob
  ): Promise<{ current: boolean; reactionEmoji?: string | null; streakDays?: number | null }> => {
    if (job.event_type === 'streak_at_risk') {
      // Re-checked at send time: a NiX sent since 20:00, a block or an unfriend makes it stale.
      const day = streakReminderDay(job.event_key);
      if (!day) return { current: false };
      const { data: days, error: statusError } = await client.rpc('get_streak_reminder_status', {
        p_recipient_id: job.recipient_id,
        p_peer_id: job.actor_id,
        p_day: day,
      });
      if (statusError) throw statusError;
      const streakDays = typeof days === 'number' ? days : 0;
      return { current: streakDays >= 3, streakDays };
    }
    if (job.event_type === 'new_nix') {
      const { data: row } = await client.from('nixes').select('sender_id, receiver_id, status')
        .eq('id', job.entity_id).maybeSingle();
      return { current: row?.sender_id === job.actor_id && row?.receiver_id === job.recipient_id && row?.status === 'sent' };
    }
    if (job.event_type === 'capture_attempt') {
      const { data: row } = await client.from('nixes').select('sender_id, receiver_id')
        .eq('id', job.entity_id).maybeSingle();
      // actor is the receiver who tried to screenshot, recipient is the sender
      return { current: row?.sender_id === job.recipient_id && row?.receiver_id === job.actor_id };
    }
    if (job.event_type === 'new_text_message') {
      const { data: row } = await client.from('text_messages').select('sender_id, receiver_id, expires_at')
        .eq('id', job.entity_id).maybeSingle();
      return { current: Boolean(row && row.sender_id === job.actor_id && row.receiver_id === job.recipient_id && new Date(row.expires_at).getTime() > Date.now()) };
    }
    if (job.event_type === 'message_reaction') {
      const { data: reaction } = await client.from('message_reactions').select('user_id, message_id, emoji')
        .eq('id', job.entity_id).maybeSingle();
      if (!reaction || reaction.user_id !== job.actor_id) return { current: false };
      const keyRest = job.event_key.startsWith('message_reaction:')
        ? job.event_key.slice('message_reaction:'.length)
        : '';
      const emojiSep = keyRest.lastIndexOf(':');
      const expectedEmoji = emojiSep >= 0 ? keyRest.slice(emojiSep + 1) : '';
      // event_key = message_reaction:{reactionId}:{emoji} — stale if emoji already changed again
      if (!expectedEmoji || reaction.emoji !== expectedEmoji) return { current: false };
      const { data: message } = await client.from('text_messages').select('sender_id, expires_at')
        .eq('id', reaction.message_id).maybeSingle();
      return {
        current: Boolean(
          message
          && message.sender_id === job.recipient_id
          && new Date(message.expires_at).getTime() > Date.now()
        ),
        reactionEmoji: reaction.emoji ?? null,
      };
    }
    const { data: row } = await client.from('friendships').select('user_id, friend_id, status')
      .eq('id', job.entity_id).maybeSingle();
    if (job.event_type === 'friend_request') {
      return { current: row?.user_id === job.actor_id && row?.friend_id === job.recipient_id && row?.status === 'pending' };
    }
    return { current: row?.user_id === job.recipient_id && row?.friend_id === job.actor_id && row?.status === 'accepted' };
  };

  const processJob = async (job: PushJob) => {
    try {
      const ttl = pushTtlSeconds(job.event_type, job.created_at);
      if (ttl === 0) {
        await markJob(job, 'skipped', 'expired_event');
        return;
      }

      const checksPreferences = job.event_type !== 'capture_attempt';
      const checksMute = job.event_type === 'new_nix'
        || job.event_type === 'new_text_message'
        || job.event_type === 'message_reaction'
        || job.event_type === 'streak_at_risk';

      // DB-12: every read below is independent, so they run as one wave instead
      // of ~7 sequential round trips. The decisions are still applied in the old
      // order (stale → blocked → category → mute → devices), so outcomes match.
      const [
        currentCheck,
        { data: blocks },
        preferencesResult,
        muteResult,
        { data: actor },
        { data: deviceRows, error: devicesError },
        { data: completedDeliveries, error: deliveriesError },
      ] = await Promise.all([
        checkCurrent(job),
        client.from('user_blocks').select('blocker_id')
          .or(`and(blocker_id.eq.${job.recipient_id},blocked_id.eq.${job.actor_id}),and(blocker_id.eq.${job.actor_id},blocked_id.eq.${job.recipient_id})`)
          .limit(1),
        checksPreferences
          ? client
            .from('notification_preferences')
            .select('messages_enabled,reactions_enabled,friends_enabled,streaks_enabled')
            .eq('user_id', job.recipient_id)
            .maybeSingle()
          : Promise.resolve({ data: null }),
        checksMute
          ? client
            .from('conversation_mutes')
            .select('muted_until')
            .eq('owner_user_id', job.recipient_id)
            .eq('peer_user_id', job.actor_id)
            .maybeSingle()
          : Promise.resolve({ data: null }),
        client.from('profiles').select('username, display_name, avatar_storage_path').eq('id', job.actor_id).maybeSingle(),
        client.from('push_devices').select('id, expo_push_token, locale')
          .eq('user_id', job.recipient_id).eq('enabled', true),
        client.from('push_notification_deliveries').select('device_id,status')
          .eq('job_id', job.id).in('status', ['ticketed', 'delivered']),
      ]);

      if (!currentCheck.current) {
        await markJob(job, 'skipped', 'stale_event');
        return;
      }
      if (blocks?.length) {
        await markJob(job, 'skipped', 'blocked_relationship');
        return;
      }
      if (checksPreferences && !isPushCategoryEnabled(job.event_type, preferencesResult.data)) {
        await markJob(job, 'skipped', 'notification_category_disabled');
        return;
      }
      if (checksMute && isConversationMuteActive(muteResult.data)) {
        await markJob(job, 'skipped', 'conversation_muted');
        return;
      }

      if (devicesError) throw devicesError;
      if (deliveriesError) throw deliveriesError;
      const completedDeviceIds = new Set((completedDeliveries ?? []).map((row) => row.device_id));
      const devices = ((deviceRows ?? []) as PushDevice[]).filter((device) => !completedDeviceIds.has(device.id));
      if (!deviceRows?.length) {
        metrics.skippedNoDevice += 1;
        await markJob(job, 'skipped', 'no_active_devices');
        return;
      }
      if (!devices.length) {
        await markJob(job, 'dispatched', null);
        return;
      }

      const { data: unreadCount, error: unreadError } = await client
        .rpc('get_unread_inbox_count_for_user', { p_user_id: job.recipient_id });
      if (unreadError) throw unreadError;
      const badge = cappedPushBadge(unreadCount);

      const actorLabel = formatPushActorLabel(actor?.display_name, actor?.username);
      // Communication notifications (NotificationService extension): sender name and a short-lived
      // avatar URL. The recipient is a friend, so the avatar is already visible to them.
      const communication = COMMUNICATION_EVENTS.has(job.event_type);
      const senderAvatarUrl = communication ? await signedAvatarUrl(client, actor?.avatar_storage_path) : null;
      const reactionEmoji = currentCheck.reactionEmoji ?? null;
      const streakDays = currentCheck.streakDays ?? null;
      let retryableFailure: string | null = null;

      for (let offset = 0; offset < devices.length; offset += 100) {
        const batch = devices.slice(offset, offset + 100);
        const messages = batch.map((device) => ({
          to: device.expo_push_token,
          sound: 'default',
          badge,
          ...pushCopy(job.event_type, actorLabel, device.locale, reactionEmoji, streakDays),
          ...(ttl === undefined ? {} : { ttl }),
          // Inline "Reply" text field (the app registers the `nix_reply` category on iOS).
          ...(REPLYABLE_EVENTS.has(job.event_type) ? { categoryId: 'nix_reply' } : {}),
          ...(communication ? { mutableContent: true } : {}),
          data: {
            version: 1,
            type: job.event_type,
            entityId: job.entity_id,
            actorId: job.actor_id,
            ...(communication ? { senderName: actorLabel } : {}),
            ...(senderAvatarUrl ? { senderAvatarUrl } : {}),
          },
        }));
        const response = await fetch(EXPO_PUSH_SEND_URL, {
          method: 'POST',
          headers: expoHeaders(expoAccessToken),
          body: JSON.stringify(messages),
        });
        if (!response.ok) {
          retryableFailure = `expo_http_${response.status}`;
          await Promise.all(batch.map((device) => client.from('push_notification_deliveries').upsert({
            job_id: job.id,
            device_id: device.id,
            status: 'failed',
            error_code: retryableFailure,
            updated_at: new Date().toISOString(),
          }, { onConflict: 'job_id,device_id' })));
          continue;
        }

        const payload = await response.json() as { data?: ExpoTicket[] };
        const tickets = Array.isArray(payload.data) ? payload.data : [];
        await Promise.all(batch.map(async (device, index) => {
          const ticket = tickets[index];
          if (ticket?.status === 'ok') {
            metrics.ticketed += 1;
            await client.from('push_notification_deliveries').upsert({
              job_id: job.id,
              device_id: device.id,
              expo_ticket_id: ticket.id,
              status: 'ticketed',
              error_code: null,
              ticket_received_at: new Date().toISOString(),
              next_receipt_check_at: new Date(Date.now() + 15 * 60_000).toISOString(),
              updated_at: new Date().toISOString(),
            }, { onConflict: 'job_id,device_id' });
            return;
          }
          const errorCode = ticket?.status === 'error' ? ticket.details?.error ?? 'expo_ticket_error' : 'missing_ticket';
          if (errorCode === 'missing_ticket') retryableFailure = errorCode;
          await client.from('push_notification_deliveries').upsert({
            job_id: job.id,
            device_id: device.id,
            status: 'failed',
            error_code: errorCode,
            receipt_checked_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }, { onConflict: 'job_id,device_id' });
          if (errorCode === 'DeviceNotRegistered') {
            await client.from('push_devices').update({
              enabled: false,
              disabled_reason: 'DeviceNotRegistered',
              updated_at: new Date().toISOString(),
            }).eq('id', device.id);
          }
        }));
      }
      await markJob(job, retryableFailure ? 'failed' : 'dispatched', retryableFailure);
    } catch (error) {
      console.error('Push job failed', { jobId: job.id, eventType: job.event_type });
      await markJob(job, 'failed', error instanceof Error ? error.name : 'unknown_error');
    }
  };

  await Promise.all(jobs.map(processJob));
  return json({
    ok: true,
    processed: jobs.length,
    skippedNoDevice: metrics.skippedNoDevice,
    ticketed: metrics.ticketed,
  });
});
