import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { ConversationSummary, Resource } from "./types";
import { groupConversations } from "./repositories";
import { IconAction, JarvisHeader, ProductIcon, ProductSheet, QuietButton, ResourceNotice, ui } from "./ProductUI";
import { product } from "./theme";

export function ConversationSearch({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <View style={styles.search}><ProductIcon name="search" />
    <TextInput accessibilityLabel="Search conversations" placeholder="Search conversations" placeholderTextColor={product.muted}
      value={value} onChangeText={onChange} style={styles.searchInput} returnKeyType="search" />
  </View>;
}
export function ConversationRow({ conversation, selected, onPress }: { conversation: ConversationSummary; selected: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={`Open conversation: ${conversation.title}`} accessibilityState={{ selected }} aria-pressed={selected}
    onPress={onPress} style={({ pressed }) => [styles.row, selected && styles.selected, pressed && ui.dim]}>
    <Text numberOfLines={2} style={[styles.title, selected && styles.selectedTitle]}>{conversation.title}</Text>
    {conversation.preview ? <Text numberOfLines={1} style={styles.preview}>{conversation.preview}</Text> : null}
  </Pressable>;
}
export function ChatsScreen({ conversations, activeId, brainLabel, sessionOnly = true, onClose, onNew, onSelect, onBrain, onRename, onArchive }: {
  conversations: Resource<ConversationSummary[]>; activeId: string; brainLabel: string; sessionOnly?: boolean;
  onClose: () => void; onNew: () => void; onSelect: (id: string) => void; onBrain: () => void;
  onRename?: (id: string, title: string) => Promise<void>; onArchive?: (id: string) => Promise<void>;
}) {
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<ConversationSummary | null>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function act(operation: () => Promise<void>) {
    if (busy) return; setBusy(true); setError("");
    try { await operation(); setEditing(null); } catch { setError("That conversation could not be updated. Please try again."); }
    finally { setBusy(false); }
  }
  const groups = conversations.status === "ready" ? groupConversations(conversations.data, search) : [];
  return <>
    <JarvisHeader title="Chats" left={<IconAction icon="closeChats" label="Close Chats" onPress={onClose} />}
      right={<IconAction icon="newConversation" label="New conversation" onPress={onNew} />} />
    <ScrollView keyboardShouldPersistTaps="handled" style={ui.fill} contentContainerStyle={styles.content}>
      <ConversationSearch value={search} onChange={setSearch} />
      {conversations.status !== "ready" ? <ResourceNotice subject="chats" status={conversations.status} />
        : !groups.length ? <Text style={ui.resourceNotice}>{search.trim() ? "No conversations match your search." : "No conversations yet. Start a new one when you’re ready."}</Text>
        : groups.map(group => <View key={group.title} style={styles.group}>
          <Text style={ui.section}>{group.title}</Text>
          {group.conversations.map(conversation => <View key={conversation.id} style={styles.editableRow}>
            <View style={ui.fill}><ConversationRow conversation={conversation}
              selected={conversation.id === activeId} onPress={() => onSelect(conversation.id)} /></View>
            {!sessionOnly && onRename && onArchive ? <QuietButton label="Edit" accessibilityLabel={`Manage conversation: ${conversation.title}`}
              onPress={() => { setEditing(conversation); setTitle(conversation.title); setError(""); }} /> : null}
          </View>)}
        </View>)}
      {sessionOnly ? <Text style={styles.sessionNote}>Only this session’s conversation is available. Starting a new one clears it.</Text> : null}
      <Pressable accessibilityRole="button" accessibilityLabel="Open Personal Brain" onPress={onBrain}
        style={({ pressed }) => [styles.brainEntry, pressed && ui.dim]}>
        <View style={styles.brainIcon}><ProductIcon name="brain" /></View>
        <View style={ui.fill}><Text style={styles.brainTitle}>Your Brain</Text><Text style={styles.brainPreview}>{brainLabel}</Text></View>
      </Pressable>
    </ScrollView>
    {editing ? <ProductSheet title="Conversation details" onClose={() => { if (!busy) setEditing(null); }}>
      <TextInput accessibilityLabel="Conversation title" value={title} onChangeText={setTitle} maxLength={96} editable={!busy} style={styles.searchInput} />
      <QuietButton label="Save title" disabled={busy || !title.trim()} onPress={() => void act(() => onRename!(editing.id, title.trim()))} />
      <QuietButton label="Archive conversation" disabled={busy} onPress={() => void act(() => onArchive!(editing.id))} />
      {error ? <Text accessibilityRole="alert" style={ui.resourceNotice}>{error}</Text> : null}
    </ProductSheet> : null}
  </>;
}
const styles = StyleSheet.create({
  content: { flexGrow: 1, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 24, gap: 16 },
  editableRow: { flexDirection: "row", alignItems: "center" },
  search: { flexDirection: "row", gap: 9, alignItems: "center", minHeight: 44, borderRadius: 14, backgroundColor: product.surface, paddingHorizontal: 13 },
  searchInput: { flex: 1, minWidth: 0, minHeight: 44, color: product.text, fontSize: 15 },
  group: { gap: 16 }, row: { minHeight: 72, paddingHorizontal: 14, paddingVertical: 11, borderRadius: 16, gap: 5, justifyContent: "center" },
  selected: { backgroundColor: product.selected }, title: { color: product.text, fontSize: 16, fontWeight: "500", lineHeight: 21 },
  selectedTitle: { fontWeight: "600" }, preview: { color: product.muted, fontSize: 13, lineHeight: 18 },
  brainEntry: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 58, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: product.surface },
  brainIcon: { width: 34, height: 34, borderRadius: 17, backgroundColor: product.selected, alignItems: "center", justifyContent: "center" },
  brainTitle: { fontSize: 15, lineHeight: 19, fontWeight: "600", color: product.text, marginBottom: 2 },
  brainPreview: { color: product.muted, fontSize: 12, lineHeight: 16 },
  sessionNote: { color: product.muted, fontSize: 12, lineHeight: 19, paddingHorizontal: 14 },
});
