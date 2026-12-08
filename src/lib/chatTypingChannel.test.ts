import { describe, expect, it, vi } from 'vitest';
import { CHAT_MESSAGE_SAVED_EVENT, CHAT_TYPING_EVENT, chatTypingTopic } from './chatTyping';
import { openChatTypingSession, type ChatTypingSessionOptions } from './chatTypingChannel';

const ME = '00000000-0000-4000-8000-000000000001';
const PEER = '00000000-0000-4000-8000-000000000002';
const TOPIC = chatTypingTopic(ME, PEER) as string;

type BroadcastHandler = (message: { payload: unknown }) => void;

function createFakeClient({ staleTopics = [] as string[] } = {}) {
  const handlers = new Map<string, BroadcastHandler>();
  let onStatus: ((status: string) => void) | null = null;
  const channel = {
    topic: `realtime:${TOPIC}`,
    on: vi.fn((_type: string, filter: { event: string }, handler: BroadcastHandler) => {
      handlers.set(filter.event, handler);
      return channel;
    }),
    subscribe: vi.fn((callback: (status: string) => void) => {
      onStatus = callback;
      return channel;
    }),
    send: vi.fn().mockResolvedValue('ok'),
  };
  const stale = staleTopics.map((topic) => ({ topic }));
  const client = {
    channel: vi.fn(() => channel),
    getChannels: vi.fn(() => stale),
    removeChannel: vi.fn().mockResolvedValue('ok'),
    realtime: { setAuth: vi.fn().mockResolvedValue(undefined) },
  };
  return {
    client: client as unknown as ChatTypingSessionOptions['client'],
    raw: client,
    channel,
    stale,
    broadcast: (event: string, payload: unknown) => handlers.get(event)?.({ payload }),
    setStatus: (status: string) => onStatus?.(status),
  };
}

function open(fake: ReturnType<typeof createFakeClient>) {
  const onPeerTyping = vi.fn();
  const onMessageSaveChanged = vi.fn();
  const session = openChatTypingSession({
    client: fake.client,
    topic: TOPIC,
    currentUserId: ME,
    peerId: PEER,
    onPeerTyping,
    onMessageSaveChanged,
  });
  return { session, onPeerTyping, onMessageSaveChanged };
}

const joined = (fake: ReturnType<typeof createFakeClient>) =>
  vi.waitFor(() => expect(fake.channel.subscribe).toHaveBeenCalled());

describe('openChatTypingSession', () => {
  it('removes leftovers of the same topic and authorizes before joining privately', async () => {
    const fake = createFakeClient({ staleTopics: [`realtime:${TOPIC}`, 'realtime:other'] });
    const { session } = open(fake);
    await joined(fake);

    expect(fake.raw.removeChannel).toHaveBeenCalledTimes(1);
    expect(fake.raw.removeChannel).toHaveBeenCalledWith(fake.stale[0]);
    expect(fake.raw.realtime.setAuth).toHaveBeenCalled();
    expect(fake.raw.channel).toHaveBeenCalledWith(TOPIC, {
      config: { private: true, broadcast: { self: false, ack: false } },
    });
    session.close();
  });

  it('sends nothing before the channel is joined', async () => {
    const fake = createFakeClient();
    const { session } = open(fake);
    await joined(fake);

    session.sender.input('h');
    session.close();
    expect(fake.channel.send).not.toHaveBeenCalled();
  });

  it('sends typing through the joined channel', async () => {
    const fake = createFakeClient();
    const { session } = open(fake);
    await joined(fake);
    fake.setStatus('SUBSCRIBED');

    session.sender.input('h');
    expect(fake.channel.send).toHaveBeenCalledTimes(1);
    expect(fake.channel.send).toHaveBeenCalledWith({
      type: 'broadcast',
      event: CHAT_TYPING_EVENT,
      payload: { v: 1, user_id: ME, typing: true },
    });
    session.close();
  });

  it('reports the peer typing and saved-message broadcasts', async () => {
    const fake = createFakeClient();
    const { session, onPeerTyping, onMessageSaveChanged } = open(fake);
    await joined(fake);

    fake.broadcast(CHAT_TYPING_EVENT, { v: 1, user_id: PEER, typing: true });
    fake.broadcast(CHAT_TYPING_EVENT, { v: 1, user_id: ME, typing: true });
    fake.broadcast(CHAT_MESSAGE_SAVED_EVENT, {});
    expect(onPeerTyping).toHaveBeenCalledTimes(1);
    expect(onPeerTyping).toHaveBeenCalledWith(true);
    expect(onMessageSaveChanged).toHaveBeenCalledTimes(1);
    session.close();
  });

  it('goes silent when the join is rejected', async () => {
    const fake = createFakeClient();
    const { session, onPeerTyping } = open(fake);
    await joined(fake);
    fake.setStatus('SUBSCRIBED');

    fake.setStatus('CHANNEL_ERROR');
    expect(fake.raw.removeChannel).toHaveBeenCalledWith(fake.channel);
    expect(onPeerTyping).toHaveBeenCalledWith(false);

    session.sender.input('hello');
    expect(fake.channel.send).not.toHaveBeenCalled();
    // A later status of the dropped channel changes nothing.
    fake.setStatus('SUBSCRIBED');
    session.sender.input('hello again');
    expect(fake.channel.send).not.toHaveBeenCalled();
    session.close();
  });

  it('tells the peer it stopped, then leaves, on close', async () => {
    const fake = createFakeClient();
    const { session } = open(fake);
    await joined(fake);
    fake.setStatus('SUBSCRIBED');
    session.sender.input('hi');

    session.close();
    expect(fake.channel.send).toHaveBeenLastCalledWith({
      type: 'broadcast',
      event: CHAT_TYPING_EVENT,
      payload: { v: 1, user_id: ME, typing: false },
    });
    expect(fake.raw.removeChannel).toHaveBeenCalledWith(fake.channel);
  });

  it('never joins when closed before the join finished', async () => {
    const fake = createFakeClient();
    const { session } = open(fake);
    session.close();
    await vi.waitFor(() => expect(fake.raw.realtime.setAuth).toHaveBeenCalled());
    await Promise.resolve();
    expect(fake.raw.channel).not.toHaveBeenCalled();
  });
});
