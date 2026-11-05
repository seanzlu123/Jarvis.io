export type ProductSurface = "conversation" | "chats" | "brain" | "voice";

export type Resource<T> =
  | { status: "ready"; data: T }
  | { status: "loading" | "empty" | "unavailable" };

export type ConversationSummary = {
  id: string;
  title: string;
  preview?: string;
  updatedAt: number;
  selected?: boolean;
};

export interface ConversationRepository {
  list(signal?: AbortSignal): Promise<Resource<ConversationSummary[]>>;
  create(signal?: AbortSignal): Promise<ConversationSummary>;
  get(id: string, signal?: AbortSignal): Promise<ConversationSummary>;
  messages?(id: string, signal?: AbortSignal): Promise<import("../assistantConversation").DialogueTurn[]>;
  rename?(id: string, title: string): Promise<ConversationSummary>;
  archive?(id: string): Promise<void>;
}

export type MemoryKind =
  | "profile" | "preference" | "goal" | "commitment"
  | "project" | "person" | "other";

export type PersonalMemory = {
  id: string;
  kind: MemoryKind;
  text: string;
  origin: "explicit" | "inferred";
  pinned: boolean;
  updatedAt: number;
};

export type MemoryDraft = Pick<PersonalMemory, "kind" | "text" | "origin">;
export interface BrainRepository {
  list(signal?: AbortSignal): Promise<Resource<PersonalMemory[]>>;
  add(memory: MemoryDraft): Promise<PersonalMemory>;
  edit(id: string, changes: MemoryDraft): Promise<PersonalMemory>;
  remove(id: string): Promise<void>;
  pin(id: string, pinned: boolean): Promise<PersonalMemory>;
}

// Supplied only by a committed memory result, never inferred by the renderer.
export type MemoryLearnedEvent = {
  conversationId: string;
  turnId: number;
  text: string;
};

export type PersonalTask = {
  id: string; title: string; notes?: string; status: "open" | "completed" | "cancelled";
  dueText?: string; dueAt?: string; priority: "low" | "normal" | "high";
};
export type PersonalResult = {
  conversation_id: string; turn_key: string; record_id: string; text: string;
  action: "remember_memory" | "update_memory" | "remove_memory" | "create_task" | "update_task" | "complete_task";
};
