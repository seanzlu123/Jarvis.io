// Explicit component-test entry. Never imported by App/index or production code.
import { useEffect, useState } from "react";
import { registerRootComponent } from "expo";
import { SafeAreaView, View } from "react-native";
import { ConversationComposer, ConversationScreen } from "../ConversationScreen";
import { ChatsScreen } from "../ChatsScreen";
import { BrainScreen } from "../BrainScreen";
import { VoiceScreen } from "../VoiceScreen";
import { ui } from "../ProductUI";
import { getVoicePersona } from "../../voicePersonas";
import type { DialogueTurn } from "../../assistantConversation";
import type { ConversationSummary, PersonalMemory, ProductSurface, Resource } from "../types";

const now = Date.now();
const turnsFixture: DialogueTurn[] = [{ id: 1, input: "text", delivery: "delivered",
  user: "I want to make Jarvis feel more personal without making the app complicated.",
  assistant: "Then the interface should disappear as much as possible. Keep the conversation central, let memory work quietly in the background, and only expose the Brain when you want to inspect or correct it.",
}];
const chatsFixture: ConversationSummary[] = [
  { id: "active", title: "Jarvis product redesign", preview: "Many chats, one shared Brain", updatedAt: now },
  { id: "course", title: "CMPSC 464", preview: "Reviewing reductions and exam strategy", updatedAt: now - 1000 },
  { id: "jobs", title: "Job search", preview: "New-grad AI infrastructure roles", updatedAt: now - 2000 },
  { id: "capstone", title: "Capstone", preview: "SPI image transfer latency", updatedAt: now - 86400000 },
  { id: "workout", title: "Workout planning", preview: "Upper body + abs", updatedAt: now - 86401000 },
];
const brainFixture: PersonalMemory[] = [
  { id: "goal-1", kind: "goal", text: "Build Jarvis into a real product", origin: "explicit", pinned: false, updatedAt: now },
  { id: "goal-2", kind: "goal", text: "Land an AI / infrastructure role", origin: "explicit", pinned: false, updatedAt: now },
  { id: "project-1", kind: "project", text: "Jarvis · active", origin: "explicit", pinned: false, updatedAt: now },
  { id: "project-2", kind: "project", text: "Penn State capstone · active", origin: "explicit", pinned: false, updatedAt: now },
  { id: "preference-1", kind: "preference", text: "Prefers direct, concise explanations", origin: "inferred", pinned: false, updatedAt: now },
  { id: "preference-2", kind: "preference", text: "Wants Jarvis to learn behavior over time", origin: "inferred", pinned: false, updatedAt: now },
  { id: "commitment-1", kind: "commitment", text: "Graduate Spring 2027", origin: "explicit", pinned: false, updatedAt: now },
];
declare global {
  interface Window {
    __productFixture: {
      calls: string[];
      surface: (surface: ProductSurface) => void;
      resource: (status: Resource<unknown>["status"]) => void;
      learned: (visible: boolean) => void;
    };
  }
}
const calls: string[] = [];
function Preview() {
  const [surface, setSurface] = useState<ProductSurface>("conversation");
  const [status, setStatus] = useState<Resource<unknown>["status"]>("ready");
  const [turns, setTurns] = useState(turnsFixture);
  const [memories, setMemories] = useState(brainFixture);
  const [learned, setLearned] = useState(true);
  const [message, setMessage] = useState("");
  const [active, setActive] = useState("active");
  useEffect(() => { window.__productFixture = { calls, surface: setSurface, resource: setStatus, learned: setLearned }; }, []);
  const onNew = () => { calls.push("new"); setTurns([]); setSurface("conversation"); };
  const send = () => { if (message.trim()) { calls.push(`send:${message}`); setTurns([...turns, { id: 2, input: "text", delivery: "delivered", user: message, assistant: "Fixture reply." }]); setMessage(""); } };
  const onClose = () => setSurface("conversation");
  const brainResource: Resource<PersonalMemory[]> = status === "ready" ? { status, data: memories } : { status };
  const chatResource: Resource<ConversationSummary[]> = status === "ready" ? { status, data: chatsFixture } : { status };
  return <SafeAreaView style={ui.page}><View style={ui.frame}>
    {surface === "conversation" ? <ConversationScreen turns={turns} tools={{}} title="Jarvis development" brainLabel="Brain: 7 memories" conversationId={active}
      notices={learned ? [{ conversationId: "active", turnId: 1, text: "prefers low-complexity interfaces" }] : []} reducedMotion switching={false}
      onChats={() => setSurface("chats")} onNew={onNew} onBrain={() => setSurface("brain")}
      composer={<ConversationComposer value={message} onChange={setMessage} onSend={send} onVoice={() => setSurface("voice")}
        onAdd={() => calls.push("actions")} onStop={() => calls.push("stop")} busy={false} disabled={false} contextLabel="Personal context is on" />} /> : null}
    {surface === "chats" ? <ChatsScreen conversations={chatResource} activeId={active} sessionOnly={false} brainLabel="7 memories · shared across chats" onClose={onClose} onNew={onNew}
      onSelect={id => { calls.push(`select:${id}`); setActive(id); setTurns(id === "active" ? turnsFixture : []); setSurface("conversation"); }} onBrain={() => setSurface("brain")} /> : null}
    {surface === "brain" ? <BrainScreen memories={brainResource} onClose={onClose}
      onAdd={async draft => { calls.push("add"); setMemories([...memories, { ...draft, id: "added", pinned: false, updatedAt: now }]); }}
      onEdit={async (id, draft) => { calls.push(`edit:${id}`); setMemories(memories.map(memory => memory.id === id ? { ...memory, ...draft } : memory)); }}
      onDelete={async id => { calls.push(`delete:${id}`); setMemories(memories.filter(memory => memory.id !== id)); }}
      onPin={async (id, pinned) => { calls.push(`pin:${id}:${pinned}`); setMemories(memories.map(memory => memory.id === id ? { ...memory, pinned } : memory)); }} /> : null}
    {surface === "voice" ? <VoiceScreen phase="listening" wanted persona={getVoicePersona("nova")} reducedMotion
      transcript="So first I want Jarvis to…" onEnd={() => { calls.push("end-voice"); onClose(); }} onRetry={() => calls.push("retry")} /> : null}
  </View></SafeAreaView>;
}
registerRootComponent(Preview);
