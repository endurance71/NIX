import { assertEquals } from 'jsr:@std/assert@1';
import {
  cappedPushBadge,
  isConversationMuteActive,
  isPushCategoryEnabled,
  streakReminderDay,
} from './push.ts';

Deno.test('push preferences filter categories but never suppress capture alerts', () => {
  const disabled = {
    messages_enabled: false,
    reactions_enabled: false,
    friends_enabled: false,
  };
  assertEquals(isPushCategoryEnabled('new_nix', disabled), false);
  assertEquals(isPushCategoryEnabled('new_text_message', disabled), false);
  assertEquals(isPushCategoryEnabled('message_reaction', disabled), false);
  assertEquals(isPushCategoryEnabled('friend_request', disabled), false);
  assertEquals(isPushCategoryEnabled('capture_attempt', disabled), true);
});

Deno.test('conversation mute supports expiry and indefinite mode', () => {
  const now = Date.parse('2026-07-29T10:00:00.000Z');
  assertEquals(isConversationMuteActive(null, now), false);
  assertEquals(isConversationMuteActive({ muted_until: null }, now), true);
  assertEquals(
    isConversationMuteActive({ muted_until: '2026-07-29T11:00:00.000Z' }, now),
    true
  );
  assertEquals(
    isConversationMuteActive({ muted_until: '2026-07-29T09:00:00.000Z' }, now),
    false
  );
});

Deno.test('push badge is bounded for iOS', () => {
  assertEquals(cappedPushBadge(-3), 0);
  assertEquals(cappedPushBadge(42), 42);
  assertEquals(cappedPushBadge(120), 99);
});

Deno.test('streak reminders follow their own preference and default on', () => {
  assertEquals(isPushCategoryEnabled('streak_at_risk', null), true);
  assertEquals(isPushCategoryEnabled('streak_at_risk', { messages_enabled: false, friends_enabled: false }), true);
  assertEquals(isPushCategoryEnabled('streak_at_risk', { streaks_enabled: false }), false);
  assertEquals(isPushCategoryEnabled('new_nix', { streaks_enabled: false }), true);
});

Deno.test('streak reminder key carries the Warsaw day', () => {
  const recipient = 'e6000000-0000-4000-8000-000000000002';
  const peer = 'e6000000-0000-4000-8000-000000000001';
  assertEquals(streakReminderDay(`streak_at_risk:2026-11-20:${recipient}:${peer}`), '2026-11-20');
  assertEquals(streakReminderDay(`streak_at_risk:2026-11-20:${recipient}`), null);
  assertEquals(streakReminderDay(`new_nix:${recipient}`), null);
});
