import { describe, expect, it } from 'vitest';
import { validChatReturnPeerId } from './previewRoute';

describe('validChatReturnPeerId', () => {
  it('returns the recipient only for returnTo=chat', () => {
    expect(validChatReturnPeerId('chat', 'peer-1')).toBe('peer-1');
    expect(validChatReturnPeerId(['chat', 'inbox'], 'peer-1')).toBe('peer-1');
  });

  it('ignores any other return target or a missing recipient', () => {
    expect(validChatReturnPeerId('https://example.com', 'peer-1')).toBeNull();
    expect(validChatReturnPeerId(undefined, 'peer-1')).toBeNull();
    expect(validChatReturnPeerId('chat', null)).toBeNull();
  });
});
