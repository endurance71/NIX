import { describe, expect, it } from 'vitest';
import { chatHeaderAccessibilityLabel, chatHeaderIdentity } from './chatHeaderIdentity';

describe('chatHeaderIdentity', () => {
  it('prefers the trimmed display name', () => {
    expect(
      chatHeaderIdentity({ username: 'ola', display_name: '  Ola K  ', avatar_emoji: '🦊' }, 'Czat'),
    ).toEqual({ title: 'Ola K', fallbackInitial: 'O', confirmUsername: 'ola', avatarEmoji: '🦊' });
  });

  it('falls back to @username when the display name is blank', () => {
    expect(chatHeaderIdentity({ username: 'bartek', display_name: '   ' }, 'Czat')).toEqual({
      title: '@bartek',
      fallbackInitial: 'b',
      confirmUsername: 'bartek',
      avatarEmoji: null,
    });
  });

  it('uses the generic title before the profile loads', () => {
    expect(chatHeaderIdentity(undefined, 'Czat')).toEqual({
      title: 'Czat',
      fallbackInitial: '?',
      confirmUsername: null,
      avatarEmoji: null,
    });
    expect(chatHeaderIdentity({ username: '' }, 'Chat')).toMatchObject({
      title: 'Chat',
      fallbackInitial: '?',
      confirmUsername: '',
    });
  });
});

describe('chatHeaderAccessibilityLabel', () => {
  it('joins only the parts that are present', () => {
    expect(chatHeaderAccessibilityLabel(['Ola', null, 'wyciszona', undefined, 'pisze…'])).toBe(
      'Ola, wyciszona, pisze…',
    );
    expect(chatHeaderAccessibilityLabel(['Ola', '', null])).toBe('Ola');
  });
});
