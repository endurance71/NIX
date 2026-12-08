import { describe, expect, it } from 'vitest';
import {
  friendInviteConfirmActions,
  friendInvitePreviewErrorKey,
  friendInviteResultFeedback,
  isFriendInviteSendSettled,
} from './friendInviteConfirm';

const profile = { id: 'p1' };

describe('friendInvitePreviewErrorKey', () => {
  it('accepts a valid preview with a profile', () => {
    expect(friendInvitePreviewErrorKey({ status: 'ok', profile })).toBeNull();
  });

  it('reports invalid or missing profiles as unavailable', () => {
    expect(friendInvitePreviewErrorKey({ status: 'invalid_profile', profile })).toBe(
      'invite.confirmProfileUnavailable',
    );
    expect(friendInvitePreviewErrorKey({ status: 'invalid_or_expired', profile })).toBe(
      'invite.confirmProfileUnavailable',
    );
    expect(friendInvitePreviewErrorKey({ status: 'own_profile', profile: null })).toBe(
      'invite.confirmProfileUnavailable',
    );
  });

  it('reports the own profile or own invite', () => {
    expect(friendInvitePreviewErrorKey({ status: 'own_profile', profile })).toBe('invite.confirmOwnProfile');
    expect(friendInvitePreviewErrorKey({ status: 'own_invite', profile })).toBe('invite.confirmOwnProfile');
  });
});

describe('friendInviteConfirmActions', () => {
  it('offers adding a new friend with Cancel', () => {
    expect(friendInviteConfirmActions('none')).toEqual({
      showPrimary: true,
      primaryLabelKey: 'profile.addFriend',
      showOpenChat: false,
      dismissLabelKey: 'common.cancel',
    });
  });

  it('offers accepting an incoming request', () => {
    expect(friendInviteConfirmActions('incoming_pending')).toMatchObject({
      showPrimary: true,
      primaryLabelKey: 'invite.confirmAcceptInvite',
    });
  });

  it('offers the chat to friends and only Close to pending requests', () => {
    expect(friendInviteConfirmActions('already_friends')).toMatchObject({
      showPrimary: false,
      showOpenChat: true,
      dismissLabelKey: 'common.close',
    });
    expect(friendInviteConfirmActions('outgoing_pending')).toMatchObject({
      showPrimary: false,
      showOpenChat: false,
      dismissLabelKey: 'common.close',
    });
  });
});

describe('isFriendInviteSendSettled', () => {
  it('is settled for friends and outgoing requests only', () => {
    expect(isFriendInviteSendSettled('already_friends')).toBe(true);
    expect(isFriendInviteSendSettled('outgoing_pending')).toBe(true);
    expect(isFriendInviteSendSettled('none')).toBe(false);
    expect(isFriendInviteSendSettled('incoming_pending')).toBe(false);
  });
});

describe('friendInviteResultFeedback', () => {
  it('maps result codes to feedback', () => {
    expect(friendInviteResultFeedback('request_sent')).toBe('success');
    expect(friendInviteResultFeedback('already_friends')).toBe('success');
    expect(friendInviteResultFeedback('accepted_reverse_request')).toBe('success');
    expect(friendInviteResultFeedback('already_requested')).toBe('info');
    expect(friendInviteResultFeedback('own_profile')).toBe('error');
    expect(friendInviteResultFeedback('invalid_profile')).toBe('error');
    expect(friendInviteResultFeedback('invalid_or_expired')).toBe('error');
    expect(friendInviteResultFeedback('own_invite')).toBe('error');
    expect(friendInviteResultFeedback('something_else')).toBe('neutral');
  });
});
