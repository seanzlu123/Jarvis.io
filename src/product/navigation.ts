import type { ConversationSummary, ProductSurface } from "./types";

export interface ConversationSessionPort {
  start(): Promise<void>;
  stop(): Promise<void>;
  // Future persisted history loading belongs in this adapter. It must honor
  // the abort signal and use public session APIs, never controller internals.
  activate(conversation: ConversationSummary, signal: AbortSignal): Promise<void>;
}
export type ConversationIdentity = { conversationId: string; revision: number };

/** Product navigation is independent of FoundationPhase. A transition masks
 * old history before stopping work and only publishes the selected identity
 * after its session is ready. Tickets also fence future repository callbacks.
 */
export class ProductNavigation {
  private state: { surface: ProductSurface; identity: ConversationIdentity; switching: boolean };
  private listeners = new Set<() => void>();
  private operation = 0;
  private activation: AbortController | null = null;
  constructor(conversationId: string, private session: ConversationSessionPort) {
    this.state = { surface: "conversation", identity: { conversationId, revision: 0 }, switching: false };
  }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(changes: Partial<typeof this.state>) {
    this.state = { ...this.state, ...changes };
    this.listeners.forEach(listener => listener());
  }
  isCurrent(ticket: ConversationIdentity) {
    return !this.state.switching && ticket.conversationId === this.state.identity.conversationId && ticket.revision === this.state.identity.revision;
  }
  async open(surface: Exclude<ProductSurface, "voice">) {
    if (this.state.switching) return;
    const operation = ++this.operation;
    if (this.state.surface === "voice") await this.session.stop();
    if (operation === this.operation) this.publish({ surface });
  }
  async enterVoice() {
    if (this.state.switching || this.state.surface === "voice") return;
    ++this.operation;
    this.publish({ surface: "voice" });
    await this.session.start();
  }
  async activate(conversation: ConversationSummary) {
    return this.transition(conversation);
  }
  async resolve(load: (signal: AbortSignal) => Promise<ConversationSummary>) {
    return this.transition(load);
  }
  private async transition(load: ConversationSummary | ((signal: AbortSignal) => Promise<ConversationSummary>)) {
    const operation = ++this.operation;
    this.activation?.abort();
    const activation = new AbortController();
    this.activation = activation;
    this.publish({ switching: true, identity: { ...this.state.identity, revision: this.state.identity.revision + 1 } });
    try {
      await this.session.stop();
      if (activation.signal.aborted) return;
      const conversation = typeof load === "function" ? await load(activation.signal) : load;
      if (activation.signal.aborted) return;
      await this.session.activate(conversation, activation.signal);
      if (activation.signal.aborted) return;
      this.publish({ surface: "conversation", switching: false, identity: { conversationId: conversation.id, revision: this.state.identity.revision } });
    } catch (error) {
      if (activation.signal.aborted || operation !== this.operation) return;
      this.publish({ switching: false });
      throw error;
    }
  }
}
