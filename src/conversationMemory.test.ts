import { describe, expect, it } from 'vitest';
import {
  createConversationMemory,
  MAX_CONVERSATION_MESSAGE_CHARS,
  MAX_CONVERSATION_MESSAGES,
  MAX_CONVERSATION_TOTAL_CHARS,
} from './conversationMemory';

describe('Conversation Memory V0', () => {
  it('preserves completed turn order and does not duplicate the current message', () => {
    const memory = createConversationMemory();
    const first = memory.beginTurn(1, 'Who is Robert Downey Jr?');
    expect(first.history).toEqual([]);
    expect(memory.completeTurn(1, 'He is an American actor.')).toBe(true);

    const followUp = memory.beginTurn(2, 'How old is he?');
    expect(followUp.history).toEqual([
      { role: 'user', content: 'Who is Robert Downey Jr?' },
      { role: 'assistant', content: 'He is an American actor.' },
    ]);
    expect(followUp.history).not.toContainEqual({ role: 'user', content: 'How old is he?' });
  });

  it('rejects stale and cancelled completions without creating fake turns', () => {
    const memory = createConversationMemory();
    memory.beginTurn(1, 'stale');
    memory.beginTurn(2, 'current');
    expect(memory.completeTurn(1, 'bogus')).toBe(false);
    memory.cancelPendingTurn(2);
    expect(memory.completeTurn(2, 'also bogus')).toBe(false);
    expect(memory.snapshot()).toEqual([]);
  });

  it('keeps only bounded, recent, completed exchanges', () => {
    const memory = createConversationMemory();
    for (let requestId = 1; requestId <= 8; requestId += 1) {
      memory.beginTurn(requestId, `user-${requestId}`);
      memory.completeTurn(requestId, `assistant-${requestId}`);
    }
    const snapshot = memory.snapshot();
    expect(snapshot).toHaveLength(MAX_CONVERSATION_MESSAGES);
    expect(snapshot[0]).toEqual({ role: 'user', content: 'user-3' });
    expect(snapshot.at(-1)).toEqual({ role: 'assistant', content: 'assistant-8' });
  });

  it('bounds individual and aggregate context without mutating returned snapshots', () => {
    const memory = createConversationMemory();
    for (let requestId = 1; requestId <= 6; requestId += 1) {
      memory.beginTurn(requestId, 'u'.repeat(MAX_CONVERSATION_MESSAGE_CHARS + 50));
      memory.completeTurn(requestId, 'a'.repeat(MAX_CONVERSATION_MESSAGE_CHARS + 50));
    }
    const snapshot = memory.snapshot();
    expect(snapshot.every((message) => message.content.length <= MAX_CONVERSATION_MESSAGE_CHARS)).toBe(true);
    expect(snapshot.reduce((total, message) => total + message.content.length, 0)).toBeLessThanOrEqual(MAX_CONVERSATION_TOTAL_CHARS);

    snapshot[0].content = 'mutated';
    expect(memory.snapshot()[0].content).not.toBe('mutated');
  });
});
