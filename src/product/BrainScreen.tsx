import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { MemoryDraft, MemoryKind, PersonalMemory, PersonalTask, Resource } from "./types";
import { memorySections } from "./repositories";
import { IconAction, JarvisHeader, ProductIcon, ProductSheet, QuietButton, ResourceNotice, ui } from "./ProductUI";
import { product } from "./theme";

export type BrainActions = {
  onAdd: (draft: MemoryDraft) => Promise<void>;
  onEdit: (id: string, draft: MemoryDraft) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onPin: (id: string, pinned: boolean) => Promise<void>;
};
export function BrainMemoryRow({ memory, onEdit, onDelete, onPin }: {
  memory: PersonalMemory; onEdit: () => void; onDelete: () => void; onPin: () => void;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={`${memory.text}. ${memory.origin}${memory.pinned ? ". Pinned" : ""}`}
    accessibilityHint="Opens memory details and editing controls" onPress={onEdit}
    accessibilityActions={[{ name: "activate", label: "Edit memory" }, { name: "delete", label: "Delete memory" }, { name: "pin", label: memory.pinned ? "Unpin memory" : "Pin memory" }]}
    onAccessibilityAction={event => { const action = event.nativeEvent.actionName; if (action === "delete") onDelete(); else if (action === "pin") onPin(); else onEdit(); }}
    style={({ pressed }) => [styles.memory, pressed && ui.dim]}>
    <ProductIcon name="memory" /><Text style={styles.memoryText}>{memory.text}{memory.pinned ? " · pinned" : ""}</Text>
  </Pressable>;
}
export function BrainSection({ kind, label, memories, onSelect, onDelete, onPin }: {
  kind: MemoryKind; label: string; memories: PersonalMemory[];
  onSelect: (memory: PersonalMemory) => void; onDelete: (memory: PersonalMemory) => void; onPin: (memory: PersonalMemory) => void;
}) {
  const items = memories.filter(memory => memory.kind === kind);
  if (!items.length) return null;
  return <View style={styles.section}><Text accessibilityRole="header" style={[ui.section, styles.sectionLabel]}>{label}</Text>
    {items.map(memory => <BrainMemoryRow key={memory.id} memory={memory} onEdit={() => onSelect(memory)}
      onDelete={() => onDelete(memory)} onPin={() => onPin(memory)} />)}</View>;
}
function MemoryEditor({ memory, onClose, onAdd, onEdit, onDelete, onPin }: BrainActions & { memory: PersonalMemory | null; onClose: () => void }) {
  const [text, setText] = useState(memory?.text ?? "");
  const [kind, setKind] = useState<MemoryKind>(memory?.kind ?? "profile");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function act(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); onClose(); }
    catch { setError("Your Brain could not be updated. Please try again."); }
    finally { setBusy(false); }
  }
  return <ProductSheet title={memory ? "Memory details" : "Add memory"} onClose={onClose}>
    {memory ? <Text style={styles.metadata}>{memory.origin === "explicit" ? "Explicit · shared by you" : "Inferred · learned from conversation"}{memory.pinned ? " · pinned" : ""}</Text> : null}
    <TextInput accessibilityLabel="Memory text" value={text} onChangeText={setText} editable={!busy} multiline
      placeholder="What would you like Jarvis to remember?" placeholderTextColor={product.muted} style={styles.editor} maxLength={1000} />
    <Text style={ui.section}>CATEGORY</Text>
    <View style={styles.categories}>{memorySections.map(([value, label]) => <Pressable key={value} accessibilityRole="button"
      accessibilityState={{ selected: value === kind }} disabled={busy} onPress={() => setKind(value)} style={[styles.category, value === kind && styles.categorySelected]}>
      <Text style={styles.metadata}>{label}</Text></Pressable>)}</View>
    <QuietButton label={busy ? "Saving…" : "Save memory"} disabled={busy || !text.trim()} onPress={() => void act(() => {
      const draft = { text: text.trim(), kind, origin: memory?.origin ?? "explicit" as const };
      return memory ? onEdit(memory.id, draft) : onAdd(draft);
    })} />
    {memory ? <>
      <QuietButton label={memory.pinned ? "Unpin memory" : "Pin memory"} disabled={busy} onPress={() => void act(() => onPin(memory.id, !memory.pinned))} />
      <QuietButton label="Delete memory" disabled={busy} onPress={() => void act(() => onDelete(memory.id))} />
    </> : null}
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
  </ProductSheet>;
}
export function BrainScreen({ memories, tasks, onCompleteTask, onClose, ...actions }: BrainActions & {
  memories: Resource<PersonalMemory[]>; tasks?: Resource<PersonalTask[]>; onCompleteTask?: (id: string) => Promise<void>; onClose: () => void;
}) {
  const [editor, setEditor] = useState<PersonalMemory | "new" | null>(null);
  const [summary, setSummary] = useState(false);
  const [error, setError] = useState("");
  const items = memories.status === "ready" ? memories.data : [];
  const explicit = items.filter(memory => memory.origin === "explicit").length;
  const editable = memories.status === "ready" || memories.status === "empty";
  async function act(action: () => Promise<void>) {
    try { await action(); setError(""); } catch { setError("Your Brain could not be updated. Please try again."); }
  }
  return <>
    <JarvisHeader title="Your Brain" left={<IconAction icon="closeBrain" label="Close Personal Brain" onPress={onClose} />}
      right={<IconAction icon="addMemory" label="Add memory" disabled={!editable} onPress={() => setEditor("new")} />} />
    <ScrollView style={ui.fill} contentContainerStyle={styles.content}>
      <Text accessibilityRole="header" style={styles.heading}>What Jarvis knows about you</Text>
      <Text style={styles.metadata}>{memories.status === "ready" ? `${items.length} memories · ${explicit} explicit · ${items.length - explicit} inferred` : "Shared across your conversations"}</Text>
      <Pressable accessibilityRole="button" disabled={!editable} onPress={() => setSummary(true)}
        style={({ pressed }) => [styles.ask, (pressed || !editable) && ui.dim]}>
        <ProductIcon name="askBrain" /><Text style={styles.askText}>What do you know about me?</Text>
      </Pressable>
      {memories.status !== "ready" ? <ResourceNotice status={memories.status} subject="brain" /> : !items.length ? <ResourceNotice status="empty" subject="brain" />
        : memorySections.map(([kind, label]) => <BrainSection key={kind} kind={kind} label={label} memories={items} onSelect={setEditor}
          onDelete={memory => void act(() => actions.onDelete(memory.id))} onPin={memory => void act(() => actions.onPin(memory.id, !memory.pinned))} />)}
      {items.length ? <View style={styles.explanation}><ProductIcon name="brainNote" /><Text style={styles.explanationText}>You can inspect, edit, pin, or delete anything Jarvis remembers.</Text></View> : null}
      {tasks ? <View style={styles.section}><Text accessibilityRole="header" style={ui.section}>OPEN COMMITMENTS</Text>
        {tasks.status === "ready" ? tasks.data.length ? tasks.data.map(task => <View key={task.id} style={styles.task}>
          <View style={ui.fill}><Text style={styles.memoryText}>{task.title}</Text>
            {task.dueText || task.dueAt ? <Text style={styles.metadata}>{task.dueText || task.dueAt}</Text> : null}</View>
          <QuietButton label="Done" accessibilityLabel={`Complete task: ${task.title}`} disabled={!onCompleteTask} onPress={() => void act(() => onCompleteTask!(task.id))} />
        </View>) : <Text style={styles.metadata}>No open commitments.</Text>
          : <Text style={styles.metadata}>{tasks.status === "loading" ? "Loading commitments…" : "Commitments are unavailable right now."}</Text>}
      </View> : null}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    </ScrollView>
    {summary ? <ProductSheet title="Brain summary" onClose={() => setSummary(false)}>
      {memories.status !== "ready" ? <ResourceNotice status={memories.status} subject="brain" /> : items.length ? items.map(memory => <Text key={memory.id} style={styles.memoryText}>{memory.text}</Text>) : <ResourceNotice status="empty" subject="brain" />}
    </ProductSheet> : null}
    {editor ? <MemoryEditor memory={editor === "new" ? null : editor} onClose={() => setEditor(null)} {...actions} /> : null}
  </>;
}
const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 24, gap: 17 },
  heading: { color: product.text, fontSize: 25, fontWeight: "600", lineHeight: 32 },
  metadata: { color: product.muted, fontSize: 13, lineHeight: 19 },
  task: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 },
  ask: { backgroundColor: product.surface, minHeight: 48, paddingHorizontal: 15, paddingVertical: 12, borderRadius: 16, flexDirection: "row", gap: 10, alignItems: "center" },
  askText: { color: product.text, fontSize: 15, fontWeight: "500", flexShrink: 1, lineHeight: 21 },
  section: { paddingBottom: 12 }, sectionLabel: { marginBottom: 5 }, memory: { minHeight: 44, gap: 10, flexDirection: "row", alignItems: "center" },
  memoryText: { color: product.text, fontSize: 15, lineHeight: 22, flexShrink: 1 },
  explanation: { alignSelf: "flex-start", maxWidth: "100%", flexDirection: "row", gap: 8, alignItems: "center", paddingHorizontal: 12, paddingVertical: 9, borderRadius: 14, backgroundColor: "rgba(17,19,24,0.75)" },
  explanationText: { color: product.muted, fontSize: 12, lineHeight: 18, flexShrink: 1 },
  editor: { minHeight: 88, maxHeight: 200, color: product.text, fontSize: 17, lineHeight: 24, padding: 12, backgroundColor: product.selected, borderRadius: 14 },
  categories: { flexDirection: "row", flexWrap: "wrap", gap: 8 }, category: { minHeight: 44, paddingHorizontal: 12, justifyContent: "center", borderRadius: 14 },
  categorySelected: { backgroundColor: product.selected }, error: { color: product.error, fontSize: 14, lineHeight: 21 },
});
