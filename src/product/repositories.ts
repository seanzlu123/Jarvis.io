import type { DialogueTurn } from "../assistantConversation";
import type {
  BrainRepository, ConversationRepository, ConversationSummary,
  MemoryDraft, PersonalMemory, Resource,
} from "./types";

/** One live, session-only conversation. Foundation owns all message history.
 * Starting again replaces this entry; no archive or persistence is implied.
 */
export class SessionConversationRepository implements ConversationRepository {
  private sequence = 0;
  private active: ConversationSummary;
  constructor(private now = Date.now) {
    this.active = this.fresh();
  }
  private fresh(): ConversationSummary {
    return { id: `session-${++this.sequence}`, title: "New conversation", updatedAt: this.now() };
  }
  current() { return { ...this.active }; }
  async list(): Promise<Resource<ConversationSummary[]>> {
    return { status: "ready", data: [this.current()] };
  }
  async create() {
    this.active = this.fresh();
    return this.current();
  }
  async get(id: string) {
    if (id !== this.active.id) throw new Error("conversation_unavailable");
    return this.current();
  }
  update(id: string, turns: DialogueTurn[]) {
    if (id !== this.active.id) return this.current();
    const last = turns.at(-1);
    const title = turns[0]?.user.slice(0, 64) || "New conversation";
    const preview = (last?.assistant || last?.user || "").slice(0, 140);
    if (title !== this.active.title || preview !== this.active.preview) {
      this.active = { ...this.active, title, preview, updatedAt: this.now() };
    }
    return this.current();
  }
}

export class UnavailableBrainRepository implements BrainRepository {
  async list(): Promise<Resource<PersonalMemory[]>> { return { status: "unavailable" }; }
  private unavailable(): never { throw new Error("brain_unavailable"); }
  async add(_memory: MemoryDraft): Promise<PersonalMemory> { return this.unavailable(); }
  async edit(_id: string, _changes: MemoryDraft): Promise<PersonalMemory> { return this.unavailable(); }
  async remove(_id: string): Promise<void> { return this.unavailable(); }
  async pin(_id: string, _pinned: boolean): Promise<PersonalMemory> { return this.unavailable(); }
}

export function groupConversations(items: ConversationSummary[], query: string, now = Date.now()) {
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  const groups = new Map<string, ConversationSummary[]>();
  for (const item of [...items].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (!`${item.title} ${item.preview ?? ""}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) continue;
    const label = item.updatedAt >= +today ? "TODAY" : item.updatedAt >= +yesterday ? "YESTERDAY" : "EARLIER";
    groups.set(label, [...(groups.get(label) ?? []), item]);
  }
  return [...groups].map(([title, conversations]) => ({ title, conversations }));
}

export const memorySections = [
  ["profile", "PROFILE"], ["goal", "GOALS"], ["project", "PROJECTS"],
  ["preference", "PREFERENCES"], ["commitment", "COMMITMENTS"],
  ["person", "PEOPLE"], ["episodic", "MEMORIES"],
] as const;
