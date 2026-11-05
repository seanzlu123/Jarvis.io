import type { PropsWithChildren } from "react";
import { Modal, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from "react-native";
import { Asset } from "expo-asset";
import { SvgUri } from "react-native-svg";
import { product } from "./theme";

const icons = {
  menu: [require("../../assets/product/1-imgOpenChats.svg"), 22],
  newChat: [require("../../assets/product/1-imgNewChat.svg"), 22],
  agent: [require("../../assets/product/1-imgEllipse.svg"), 8],
  learned: [require("../../assets/product/1-imgEllipse1.svg"), 6],
  add: [require("../../assets/product/1-imgAdd.svg"), 20],
  mic: [require("../../assets/product/1-imgMic.svg"), 20],
  closeChats: [require("../../assets/product/2-imgClose.svg"), 22],
  newConversation: [require("../../assets/product/2-imgNewConversation.svg"), 22],
  search: [require("../../assets/product/2-imgSearchIcon.svg"), 18],
  brain: [require("../../assets/product/2-imgBrain.svg"), 19],
  closeBrain: [require("../../assets/product/3-imgClose.svg"), 22],
  addMemory: [require("../../assets/product/3-imgAddMemory.svg"), 22],
  askBrain: [require("../../assets/product/3-imgBrainIcon.svg"), 19],
  memory: [require("../../assets/product/3-imgEllipse.svg"), 6],
  brainNote: [require("../../assets/product/3-imgEllipse1.svg"), 6],
  endVoice: [require("../../assets/product/4-imgEndVoice.svg"), 22],
} as const;
export type ProductIconName = keyof typeof icons;
export function ProductIcon({ name }: { name: ProductIconName }) {
  const [source, size] = icons[name];
  return <View testID={`product-icon-${name}`} pointerEvents="none" accessible={false} style={{ width: size, height: size }}>
    <SvgUri uri={Asset.fromModule(source).uri} width={size} height={size} />
  </View>;
}
export function IconAction({ icon, label, onPress, disabled = false }: {
  icon: ProductIconName; label: string; onPress: () => void; disabled?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [ui.iconAction, (pressed || disabled) && ui.dim]}>
    <ProductIcon name={icon} />
  </Pressable>;
}
export function JarvisHeader({ title, left, right }: {
  title: string; left: React.ReactNode; right?: React.ReactNode;
}) {
  return <View style={ui.header}>{left}<Text accessibilityRole="header" style={ui.headerTitle}>{title}</Text>
    {right ?? <View style={ui.iconAction} />}</View>;
}
export function AgentLabel() {
  return <View style={ui.agent}><ProductIcon name="agent" /><Text style={ui.section}>JARVIS</Text></View>;
}
export function MemoryLearnedNotice({ text, onPress }: { text: string; onPress?: () => void }) {
  const content = <><ProductIcon name="learned" /><Text style={ui.noticeText}>Learned: {text}</Text></>;
  return onPress ? <Pressable accessibilityRole="button" accessibilityLabel={`Learned: ${text}. Open your Brain`}
    onPress={onPress} style={ui.noticeAction}><View style={ui.notice}>{content}</View></Pressable>
    : <View style={ui.notice}>{content}</View>;
}
export function QuietButton({ label, accessibilityLabel, onPress, disabled = false }: { label: string; accessibilityLabel?: string; onPress: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [ui.quietButton, (pressed || disabled) && ui.dim]}><Text style={ui.buttonText}>{label}</Text></Pressable>;
}
export function ResourceNotice({ status, subject }: { status: "loading" | "empty" | "unavailable"; subject: "chats" | "brain" }) {
  const copy = status === "loading" ? (subject === "brain" ? "Loading your Brain…" : "Loading conversations…")
    : status === "unavailable" ? (subject === "brain" ? "Your Brain is not available yet." : "Your conversations are not available right now.")
    : subject === "brain" ? "Your Brain is ready for its first memory." : "No conversations yet. Start a new one when you’re ready.";
  return <Text accessibilityLiveRegion="polite" style={ui.resourceNotice}>{copy}</Text>;
}
export function ProductSheet({ title, onClose, children }: PropsWithChildren<{ title: string; onClose: () => void }>) {
  return <Modal visible transparent animationType="none" onRequestClose={onClose}>
    <View style={ui.scrim}><SafeAreaView style={ui.sheet}>
      <JarvisHeader title={title} left={<IconAction icon="closeChats" label={`Close ${title}`} onPress={onClose} />} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.sheetContent}>{children}</ScrollView>
    </SafeAreaView></View>
  </Modal>;
}
export const ui = StyleSheet.create({
  fill: { flex: 1 }, page: { flex: 1, backgroundColor: product.background },
  frame: { flex: 1, width: "100%", maxWidth: 680, alignSelf: "center" },
  header: { minHeight: 58, paddingHorizontal: 7, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  headerTitle: { flex: 1, textAlign: "center", color: product.text, fontSize: 18, fontWeight: "600", paddingVertical: 10 },
  iconAction: { width: 44, minHeight: 44, justifyContent: "center", alignItems: "center" },
  dim: { opacity: 0.5 }, section: { fontSize: 11, fontWeight: "600", lineHeight: 15, color: product.muted },
  agent: { flexDirection: "row", alignItems: "center", gap: 8 },
  notice: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "rgba(17,19,24,0.8)", borderRadius: 14, paddingHorizontal: 10, paddingVertical: 7, alignSelf: "flex-start", maxWidth: "100%" },
  noticeAction: { minHeight: 44, alignSelf: "flex-start", maxWidth: "100%", justifyContent: "center" }, noticeText: { color: product.muted, fontSize: 12, lineHeight: 15, flexShrink: 1 },
  quietButton: { minHeight: 44, paddingHorizontal: 18, paddingVertical: 12, borderRadius: 22, backgroundColor: product.surface, justifyContent: "center", alignItems: "center" },
  buttonText: { color: product.text, fontSize: 14, fontWeight: "500" },
  resourceNotice: { color: product.muted, fontSize: 15, lineHeight: 23, paddingVertical: 24 },
  scrim: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.65)" },
  sheet: { backgroundColor: product.surface, maxHeight: "90%", borderTopLeftRadius: 24, borderTopRightRadius: 24, width: "100%", maxWidth: 680, alignSelf: "center" },
  sheetContent: { padding: 20, gap: 16 },
});
