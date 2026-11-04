import { useLayoutEffect, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import type { DialogueTurn } from "../assistantConversation";
import type { ToolDisplay } from "../tools/types";
import { ToolResults } from "../tools/ToolResults";
import type { MemoryLearnedEvent } from "./types";
import { AgentLabel, IconAction, JarvisHeader, MemoryLearnedNotice, ProductIcon, ui } from "./ProductUI";
import { product } from "./theme";

export function ConversationComposer({ value, onChange, onSend, onVoice, onAdd, onStop, busy, disabled, contextLabel }: {
  value: string; onChange: (value: string) => void; onSend: () => void;
  onVoice: () => void; onAdd: () => void; onStop: () => void;
  busy: boolean; disabled: boolean; contextLabel: string;
}) {
  const input = useRef<TextInput | null>(null);
  const [inputHeight, setInputHeight] = useState(46);
  function measureWebInput() {
    if (Platform.OS !== "web" || !input.current) return;
    // RN Web reports scrollHeight, which includes an already assigned height.
    // Measure the intrinsic height so deleting text can also shrink the field.
    const element = input.current as unknown as HTMLTextAreaElement;
    const previous = element.style.height;
    element.style.height = "auto";
    const measured = element.scrollHeight;
    element.style.height = previous;
    setInputHeight(Math.max(46, Math.min(132, measured)));
  }
  useLayoutEffect(measureWebInput, [value]);
  const label = busy ? "Stop reply" : value.trim() ? "Send" : "Start voice mode";
  return <View style={styles.composerArea}>
    <View style={styles.composer}>
      <IconAction icon="add" label="Conversation actions" onPress={onAdd} disabled={disabled} />
      <TextInput ref={input} accessibilityLabel="Message Jarvis" placeholder="Message Jarvis" placeholderTextColor={product.muted}
        value={value} onChangeText={onChange} onSubmitEditing={onSend} multiline numberOfLines={1} submitBehavior="submit"
        onLayout={measureWebInput} onContentSizeChange={event => {
          if (Platform.OS !== "web") setInputHeight(Math.max(46, Math.min(132, event.nativeEvent.contentSize.height)));
        }} maxLength={2000} editable={!disabled && !busy} returnKeyType="send" style={[styles.input, { height: inputHeight }]} />
      <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
        onPress={busy ? onStop : value.trim() ? onSend : onVoice} style={({ pressed }) => [styles.actionTarget, (pressed || disabled) && ui.dim]}>
        <LinearGradient colors={[product.blue, product.violet]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.energy}>
          {busy ? <View style={styles.stop} /> : value.trim() ? <Text style={styles.send}>↑</Text> : <ProductIcon name="mic" />}
        </LinearGradient>
      </Pressable>
    </View>
    <Text style={styles.contextStatus}>{contextLabel}</Text>
  </View>;
}

export function ConversationScreen({ turns, tools, notices = [], conversationId, title, brainLabel,
  reducedMotion, switching, onChats, onNew, onBrain, children, composer }: {
  turns: DialogueTurn[]; tools: Record<number, ToolDisplay[]>; notices?: MemoryLearnedEvent[];
  conversationId: string; title: string; brainLabel: string; reducedMotion: boolean; switching: boolean;
  onChats: () => void; onNew: () => void; onBrain: () => void;
  children?: React.ReactNode; composer: React.ReactNode;
}) {
  const scroll = useRef<ScrollView | null>(null);
  return <>
    <JarvisHeader title="Jarvis" left={<IconAction icon="menu" label="Open Chats" onPress={onChats} disabled={switching} />}
      right={<IconAction icon="newChat" label="New conversation" onPress={onNew} disabled={switching} />} />
    <ScrollView ref={scroll} style={ui.fill} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled"
      onContentSizeChange={() => { if (turns.length) scroll.current?.scrollToEnd({ animated: !reducedMotion }); }}>
      <View style={styles.chips}>
        <View style={styles.chip}><Text numberOfLines={1} style={styles.chipText}>{title}</Text></View>
        <Pressable accessibilityRole="button" accessibilityLabel="Open Personal Brain" onPress={onBrain}
          style={({ pressed }) => [styles.brainChip, pressed && ui.dim]}>
          <View style={styles.chip}><Text style={styles.chipText}>{brainLabel}</Text></View>
        </Pressable>
      </View>
      {switching ? <Text style={styles.placeholder}>Opening conversation…</Text> : <>
        {!turns.length ? <Text style={styles.user}>What’s on your mind?</Text> : null}
        {turns.map(turn => <View key={turn.id} style={styles.exchange}>
          <Text selectable style={styles.user}>{turn.user}</Text>
          {turn.assistant ? <View style={styles.answer}>
            <AgentLabel /><Text selectable style={styles.assistant}>{turn.assistant}</Text>
            {["partial", "cancelled", "failed"].includes(turn.delivery) ? <Text style={styles.placeholder}>
              {turn.delivery === "partial" ? "Reply interrupted" : turn.delivery === "failed" ? "Delivery interrupted" : "Reply stopped"}
            </Text> : null}
            {notices.filter(notice => notice.conversationId === conversationId && notice.turnId === turn.id).map((notice, i) =>
              <MemoryLearnedNotice key={i} text={notice.text} onPress={onBrain} />)}
          </View> : null}
          <ToolResults results={tools[turn.id] ?? []} />
        </View>)}
        {children}
      </>}
    </ScrollView>
    {composer}
  </>;
}
const styles = StyleSheet.create({
  content: { paddingHorizontal: 22, paddingTop: 28, paddingBottom: 24, gap: 22 },
  chips: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  chip: { backgroundColor: product.selected, borderRadius: 18, paddingHorizontal: 13, paddingVertical: 8, maxWidth: "100%" },
  brainChip: { minHeight: 44, justifyContent: "center", maxWidth: "100%" },
  chipText: { color: product.muted, fontSize: 13, fontWeight: "500", lineHeight: 17 },
  exchange: { gap: 22 }, user: { fontSize: 20, lineHeight: 25, fontWeight: "500", color: product.text },
  answer: { gap: 12 }, assistant: { color: product.text, fontSize: 17, lineHeight: 21.25 },
  placeholder: { color: product.muted, fontSize: 13, lineHeight: 20 },
  composerArea: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, gap: 10 },
  composer: { backgroundColor: product.surface, borderRadius: 29, minHeight: 58, paddingLeft: 2, paddingRight: 6, flexDirection: "row", alignItems: "center", gap: 4 },
  input: { flex: 1, minWidth: 0, minHeight: 44, maxHeight: 132, paddingVertical: 12, fontSize: 16, color: product.text, lineHeight: 22 },
  actionTarget: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  energy: { height: 42, width: 42, borderRadius: 21, alignItems: "center", justifyContent: "center" },
  stop: { width: 12, height: 12, borderRadius: 2, backgroundColor: product.text }, send: { color: "#fff", fontSize: 26, lineHeight: 30 },
  contextStatus: { color: product.muted, fontSize: 11, fontWeight: "500", lineHeight: 15 },
});
