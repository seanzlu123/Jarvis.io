import type { ConversationMessage } from "./conversationMemory";
export type Delivery =
  | "pending"
  | "partial"
  | "delivered"
  | "cancelled"
  | "failed";
export type DialogueTurn = {
  id: number;
  user: string;
  assistant: string;
  delivery: Delivery;
  input: "voice" | "text";
};
export class AssistantConversation {
  private turns: DialogueTurn[] = [];
  private restored = false;
  snapshot() {
    return this.turns.map((t) => ({ ...t }));
  }
  accept(id: number, user: string, input: DialogueTurn["input"]) {
    const prior = this.turns.find((t) => t.id === id);
    if (prior) {
      prior.user = user.trim().slice(0, 2000);
      prior.delivery = "pending";
      prior.assistant = "";
    } else
      this.turns.push({
        id,
        user: user.trim().slice(0, 2000),
        assistant: "",
        delivery: "pending",
        input,
      });
    this.trim();
  }
  update(id: number, response: string, delivery: Delivery) {
    const turn = this.turns.find((t) => t.id === id);
    if (turn) {
      turn.assistant = response.slice(0, 10000);
      turn.delivery = delivery;
      this.trim();
    }
  }
  private trim() {
    while (
      this.turns.length > (this.restored ? 500 : 6) || (!this.restored &&
      this.turns.reduce((n, t) => n + t.user.length + t.assistant.length, 0) >
        12000)
    )
      this.turns.shift();
  }
  history(excludeId: number): ConversationMessage[] {
    const result: ConversationMessage[] = [];
    for (const turn of this.turns.filter((t) => t.id !== excludeId)) {
      result.push({ role: "user", content: turn.user.slice(0, 2000) });
      // Interrupted/failed output remains visible, but is not claimed as heard.
      if (turn.assistant && turn.delivery === "delivered")
        result.push({
          role: "assistant",
          content: turn.assistant.slice(0, 2000),
        });
    }
    let chars = result.reduce((n, m) => n + m.content.length, 0);
    while (result.length > 12 || chars > 12000)
      chars -= result.shift()!.content.length;
    return result;
  }
  clear() {
    this.turns = [];
    this.restored = false;
  }
  restore(turns: DialogueTurn[]) {
    this.restored = true;
    this.turns = turns.slice(-500).map(turn => ({ ...turn }));
  }
}
