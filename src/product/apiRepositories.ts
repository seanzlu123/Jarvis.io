import { API_BASE_URL } from "../apiConfig";
import { authenticatedFetch, privateAccess } from "../privateAccess";
import type { DialogueTurn } from "../assistantConversation";
import { SessionConversationRepository } from "./repositories";
import type { BrainRepository, ConversationRepository, ConversationSummary, MemoryDraft, PersonalMemory, PersonalTask, Resource } from "./types";

export class PersistenceError extends Error {
  constructor(readonly status: number, readonly code = "persistence_unavailable") { super(code); }
}
let requestTail: Promise<void> = Promise.resolve();

export async function personalRequest<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const principal = privateAccess.principal();
  const abort = new AbortController();
  const cancel = () => abort.abort();
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) abort.abort();
  const timer = setTimeout(cancel, 6000);
  const prior = requestTail;
  let release!: () => void;
  requestTail = new Promise<void>(resolve => { release = resolve; });
  try {
    await prior;
    if (abort.signal.aborted || principal !== privateAccess.principal()) throw new Error("request_cancelled");
    const response = await authenticatedFetch(`${API_BASE_URL}${path}`, { method, signal: abort.signal, cache: "no-store", redirect: "error",
      headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) throw new PersistenceError(response.status, response.status === 400 ? "personal_data_refused" : "persistence_unavailable");
    const data: T = await response.json();
    if (abort.signal.aborted || principal !== privateAccess.principal()) throw new Error("request_cancelled");
    return data;
  } finally { release(); clearTimeout(timer); signal?.removeEventListener("abort", cancel); abort.abort(); }
}

type ConversationRow = { id: string; title: string; updated_at: string };
type MessageRow = { id: string; role: "user" | "assistant"; content: string; mode: "text" | "voice"; turn_key: string };
type MemoryRow = { id: string; kind: PersonalMemory["kind"]; text: string; pinned: boolean; updated_at: string; origin: "explicit" };
type TaskRow = { id: string; title: string; notes: string | null; status: PersonalTask["status"]; due_text: string | null; due_at: string | null; priority: PersonalTask["priority"] };
const conversation = (row: ConversationRow): ConversationSummary => ({ id: row.id, title: row.title, updatedAt: Date.parse(row.updated_at) });
const memory = (row: MemoryRow): PersonalMemory => ({ id: row.id, kind: row.kind, text: row.text, pinned: row.pinned, origin: "explicit", updatedAt: Date.parse(row.updated_at) });
const task = (row: TaskRow): PersonalTask => ({ id: row.id, title: row.title, notes: row.notes ?? undefined, status: row.status, dueText: row.due_text ?? undefined, dueAt: row.due_at ?? undefined, priority: row.priority });

/** Server conversations, with an honest session-only mode when persistence was
 * unavailable at login. Never downgrade an established persistent chat on error. */
export class ApiConversationRepository implements ConversationRepository {
  private fallback = new SessionConversationRepository();
  private active = this.fallback.current();
  persistent = false;
  current() { return this.active; }
  reset() { this.fallback = new SessionConversationRepository(); this.active = this.fallback.current(); this.persistent = false; return this.active; }
  async initialize(signal?: AbortSignal) {
    try {
      const rows = await personalRequest<ConversationRow[]>("/conversations?limit=100", "GET", undefined, signal);
      const selected = rows.length ? conversation(rows[0])
        : conversation(await personalRequest<ConversationRow>("/conversations", "POST", {}, signal));
      if (signal?.aborted) throw new Error("request_cancelled");
      this.persistent = true;
      return selected;
    } catch (error) {
      if (this.persistent || signal?.aborted || (error instanceof PersistenceError && ![503, 404].includes(error.status))) throw error;
      return this.fallback.current();
    }
  }
  async list(signal?: AbortSignal): Promise<Resource<ConversationSummary[]>> {
    if (!this.persistent) return this.fallback.list();
    try { return { status: "ready", data: (await personalRequest<ConversationRow[]>("/conversations?limit=100", "GET", undefined, signal)).map(conversation) }; }
    catch { return { status: "unavailable" }; }
  }
  async create(signal?: AbortSignal) {
    if (!this.persistent) return this.fallback.create();
    return conversation(await personalRequest<ConversationRow>("/conversations", "POST", {}, signal));
  }
  async get(id: string, signal?: AbortSignal) {
    if (!this.persistent) return this.fallback.get(id);
    return conversation(await personalRequest<ConversationRow>(`/conversations/${id}`, "GET", undefined, signal));
  }
  activate(value: ConversationSummary) { this.active = value; }
  update(id: string, turns: DialogueTurn[]) {
    if (!this.persistent && id === this.active.id) {
      const next = this.fallback.update(id, turns);
      if (next.title !== this.active.title || next.preview !== this.active.preview) this.active = next;
    }
    return this.active;
  }
  async messages(id: string, signal?: AbortSignal): Promise<DialogueTurn[]> {
    if (!this.persistent) return [];
    // Fetch bounded pages for display; model context remains separately bounded.
    const rows: MessageRow[] = [];
    for (let offset = 0; offset < 1000; offset += 100) {
      const page = await personalRequest<MessageRow[]>(`/conversations/${id}/messages?limit=100&offset=${offset}&newest_first=true`, "GET", undefined, signal);
      rows.push(...page); if (page.length < 100) break;
    }
    const groups = new Map<string, DialogueTurn>();
    for (const row of rows.reverse()) {
      let turn = groups.get(row.turn_key);
      if (!turn) { turn = { id: groups.size + 1, user: "", assistant: "", delivery: "cancelled", input: row.mode }; groups.set(row.turn_key, turn); }
      if (row.role === "user") turn.user = row.content;
      else { turn.assistant = row.content; turn.delivery = "delivered"; }
    }
    // A bounded page can start with the assistant half of an older exchange.
    return [...groups.values()].filter(turn => turn.user);
  }
  async rename(id: string, title: string) { return conversation(await personalRequest<ConversationRow>(`/conversations/${id}`, "PATCH", { title })); }
  async archive(id: string) { await personalRequest(`/conversations/${id}`, "DELETE"); }
}

export class ApiBrainRepository implements BrainRepository {
  async list(signal?: AbortSignal): Promise<Resource<PersonalMemory[]>> {
    try { return { status: "ready", data: (await personalRequest<MemoryRow[]>("/brain/memories?limit=100", "GET", undefined, signal)).map(memory) }; }
    catch { return { status: "unavailable" }; }
  }
  private draft(value: MemoryDraft) { return { kind: value.kind, text: value.text }; }
  async add(value: MemoryDraft) { return memory(await personalRequest<MemoryRow>("/brain/memories", "POST", this.draft(value))); }
  async edit(id: string, value: MemoryDraft) { return memory(await personalRequest<MemoryRow>(`/brain/memories/${id}`, "PATCH", this.draft(value))); }
  async remove(id: string) { await personalRequest(`/brain/memories/${id}`, "DELETE"); }
  async pin(id: string, pinned: boolean) { return memory(await personalRequest<MemoryRow>(`/brain/memories/${id}`, "PATCH", { pinned })); }
}

export class ApiTaskRepository {
  async list(signal?: AbortSignal): Promise<Resource<PersonalTask[]>> {
    try { return { status: "ready", data: (await personalRequest<TaskRow[]>("/tasks?status=open&limit=100", "GET", undefined, signal)).map(task) }; }
    catch { return { status: "unavailable" }; }
  }
  async complete(id: string) { await personalRequest(`/tasks/${id}/complete`, "POST"); }
}
