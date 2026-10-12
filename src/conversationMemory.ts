// Conversation Memory V0: bounded, in-process dialogue context only.
// This is intentionally separate from any future persistent Personal Brain.

export type ConversationRole = 'user' | 'assistant';

export type ConversationMessage = {
  role: ConversationRole;
  content: string;
};

export const MAX_CONVERSATION_MESSAGES = 12;
export const MAX_CONVERSATION_MESSAGE_CHARS = 2_000;
export const MAX_CONVERSATION_TOTAL_CHARS = 12_000;

type PendingTurn = {
  requestId: number;
  userMessage: string;
};

function boundedContent(content: string) {
  return content.trim().slice(0, MAX_CONVERSATION_MESSAGE_CHARS);
}

function cloneMessages(messages: ConversationMessage[]) {
  return messages.map((message) => ({ ...message }));
}

export function createConversationMemory() {
  let messages: ConversationMessage[] = [];
  let pendingTurn: PendingTurn | null = null;

  return {
    snapshot(): ConversationMessage[] {
      return cloneMessages(messages);
    },

    beginTurn(requestId: number, userMessage: string) {
      pendingTurn = {
        requestId,
        userMessage: boundedContent(userMessage),
      };
      return { history: cloneMessages(messages) };
    },

    completeTurn(requestId: number, assistantMessage: string) {
      if (pendingTurn?.requestId !== requestId) {
        return false;
      }

      const userContent = pendingTurn.userMessage;
      const assistantContent = boundedContent(assistantMessage);
      pendingTurn = null;
      if (!userContent || !assistantContent) {
        return false;
      }

      messages.push(
        { role: 'user', content: userContent },
        { role: 'assistant', content: assistantContent },
      );

      const totalChars = () =>
        messages.reduce((total, message) => total + message.content.length, 0);
      while (
        messages.length > MAX_CONVERSATION_MESSAGES ||
        totalChars() > MAX_CONVERSATION_TOTAL_CHARS
      ) {
        // Memory contains completed exchanges, so evict the oldest pair.
        messages.splice(0, 2);
      }
      return true;
    },

    cancelPendingTurn(requestId?: number) {
      if (requestId === undefined || pendingTurn?.requestId === requestId) {
        pendingTurn = null;
      }
    },
  };
}

export type ConversationMemory = ReturnType<typeof createConversationMemory>;
