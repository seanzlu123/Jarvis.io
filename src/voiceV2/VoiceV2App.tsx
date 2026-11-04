import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, BackHandler, KeyboardAvoidingView, Platform, SafeAreaView, StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { VoiceLabScreen } from "../screens/VoiceLabScreen";
import { getVoicePersona } from "../voicePersonas";
import { useReducedMotion } from "../useReducedMotion";
import { useVoicePreference } from "../useVoicePreference";
import { useFoundationSession } from "./useFoundationSession";
import { DIAGNOSTICS_ENABLED } from "./foundationConfig";
import { LocationApproval } from "../tools/ToolResults";
import { privateAccess } from "../privateAccess";
import { ConversationComposer, ConversationScreen } from "../product/ConversationScreen";
import { ChatsScreen } from "../product/ChatsScreen";
import { BrainScreen } from "../product/BrainScreen";
import { VoiceScreen } from "../product/VoiceScreen";
import { ProductNavigation } from "../product/navigation";
import { SessionConversationRepository, UnavailableBrainRepository } from "../product/repositories";
import type { ConversationSummary, MemoryLearnedEvent, PersonalMemory, Resource } from "../product/types";
import { ProductDiagnostics } from "../product/ProductDiagnostics";
import { ProductSheet, QuietButton, ui } from "../product/ProductUI";
import { product } from "../product/theme";
import { voiceErrorCopy } from "../product/presentation";

export function VoiceV2App({ memoryEvents = [] }: { memoryEvents?: MemoryLearnedEvent[] } = {}) {
  const preference = useVoicePreference();
  const voice = useFoundationSession(preference.activeId);
  const voiceRef = useRef(voice); voiceRef.current = voice;
  const reducedMotion = useReducedMotion();
  const [repository] = useState(() => new SessionConversationRepository());
  const [brain] = useState(() => new UnavailableBrainRepository());
  const minimumSessionEpoch = useRef(0);
  const [navigation] = useState(() => new ProductNavigation(repository.current().id, {
    start: () => voiceRef.current.start(), stop: () => voiceRef.current.stop(),
    activate: async (_conversation, signal) => {
      if (!signal.aborted) minimumSessionEpoch.current = voiceRef.current.newConversation();
    },
  }));
  const state = useSyncExternalStore(navigation.subscribe, navigation.snapshot, navigation.snapshot);
  const [summary, setSummary] = useState(repository.current());
  const [conversations, setConversations] = useState<Resource<ConversationSummary[]>>({ status: "loading" });
  const [memories, setMemories] = useState<Resource<PersonalMemory[]>>({ status: "loading" });
  const [composer, setComposer] = useState("");
  const [actions, setActions] = useState(false);
  const [diagnostics, setDiagnostics] = useState(false);
  const [voiceLab, setVoiceLab] = useState(false);
  const [testing, setTesting] = useState(false);
  const [openingLab, setOpeningLab] = useState(false);
  const [error, setError] = useState("");
  const creating = useRef(false);
  const blocked = state.switching || testing || openingLab;
  const historyReady = voice.identity.session_epoch >= minimumSessionEpoch.current;
  const busy = ["preparing", "committing", "thinking", "buffering", "speaking"].includes(voice.phase);

  useEffect(() => {
    if (!state.switching && historyReady) setSummary(repository.update(state.identity.conversationId, voice.turns));
  }, [repository, state.identity, state.switching, voice.turns, historyReady]);
  useEffect(() => {
    const abort = new AbortController();
    setConversations({ status: "loading" });
    void repository.list().then(result => { if (!abort.signal.aborted) setConversations(result); })
      .catch(() => { if (!abort.signal.aborted) setConversations({ status: "unavailable" }); });
    return () => abort.abort();
  }, [repository, state.surface, summary]);
  useEffect(() => {
    const abort = new AbortController();
    void brain.list().then(result => { if (!abort.signal.aborted) setMemories(result); })
      .catch(() => { if (!abort.signal.aborted) setMemories({ status: "unavailable" }); });
    return () => abort.abort();
  }, [brain]);
  useEffect(() => {
    let principal = privateAccess.principal();
    return privateAccess.subscribe(() => {
      const next = privateAccess.principal();
      if (principal && next !== principal) {
        setComposer(""); setActions(false); setVoiceLab(false); setDiagnostics(false); setError("");
        void repository.create().then(current => navigation.activate(current)).catch(() => setError("Could not open a new conversation."));
      }
      principal = next;
    });
  }, [repository, navigation]);
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (voiceLab) { setVoiceLab(false); return true; }
      if (state.surface === "conversation") return false;
      void navigation.open("conversation"); return true;
    });
    return () => back.remove();
  }, [navigation, state.surface, voiceLab]);

  async function newConversation() {
    if (creating.current || blocked) return;
    creating.current = true;
    setComposer(""); setError("");
    try { await navigation.activate(await repository.create()); }
    catch { setError("Could not open a new conversation. Please try again."); }
    finally { creating.current = false; }
  }
  async function selectConversation(id: string) {
    if (blocked) return;
    try {
      const selected = await repository.get(id);
      if (selected.id === state.identity.conversationId) await navigation.open("conversation");
      else await navigation.activate(selected);
      setError("");
    } catch { setError("That conversation is not available right now."); }
  }
  function send() {
    if (!composer.trim() || busy || blocked) return;
    const text = composer; setComposer("");
    void voice.sendText(text);
  }
  async function openVoiceLab() {
    if (blocked) return;
    setOpeningLab(true); setActions(false);
    try { await voice.stop(); await navigation.open("conversation"); setVoiceLab(true); }
    finally { setOpeningLab(false); }
  }
  async function signOut() {
    setActions(false);
    try { await voice.stop(); await privateAccess.signOut(); }
    catch { Alert.alert("Sign out incomplete", "This session is closed, but the saved sign-in could not be removed. Keep the app open and try again before closing it.", [{ text: "Try again", onPress: () => void signOut() }]); }
  }
  async function updateBrain(action: () => Promise<unknown>) {
    await action(); setMemories(await brain.list());
  }
  const brainLabel = memories.status === "ready" ? `${memories.data.length} memories · shared across chats` : "Shared across chats · available soon";
  const location = !state.switching && voice.locationRequest ? <LocationApproval key={voice.locationRequest.request_id}
    acquiring={voice.locationRequest.acquiring} onShare={() => void voice.shareLocation()}
    onPlace={voice.locationPlace} onDecline={voice.declineLocation} /> : null;
  const retryText = voice.turns.at(-1)?.input === "text" && voice.turns.at(-1)?.delivery === "failed";

  if (voiceLab) return <VoiceLabScreen activeId={preference.activeId} storageError={preference.storageError}
    onSave={preference.save} onBack={() => setVoiceLab(false)} />;
  return <SafeAreaView style={ui.page}>
    <StatusBar style="light" />
    <KeyboardAvoidingView style={ui.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <View style={ui.frame}>
        {state.surface === "conversation" ? <ConversationScreen turns={historyReady ? voice.turns : []} tools={historyReady ? voice.toolResults : {}} notices={memoryEvents}
          conversationId={state.identity.conversationId} title={summary.title}
          brainLabel={memories.status === "ready" ? `Brain: ${memories.data.length} memories` : "Your Brain"}
          reducedMotion={reducedMotion} switching={state.switching || !historyReady} onChats={() => void navigation.open("chats")}
          onNew={() => void newConversation()} onBrain={() => void navigation.open("brain")}
          composer={<ConversationComposer value={composer} onChange={setComposer} onSend={send}
            onVoice={() => { if (preference.ready && !blocked) void navigation.enterVoice(); }}
            onAdd={() => setActions(true)} onStop={voice.interrupt} busy={busy} disabled={!preference.ready || blocked}
            contextLabel="Conversation context is on" />}>
          {voice.toolStatus ? <Text accessibilityLiveRegion="polite" style={styles.note}>{voice.toolStatus}</Text> : null}
          {location}
          {voice.error ? <View style={styles.errorBox}><Text accessibilityRole="alert" style={styles.error}>{voiceErrorCopy(voice.error)}</Text>
            <QuietButton label={retryText ? "Retry reply" : "Retry connection"} disabled={blocked}
              onPress={() => { if (retryText) void voice.retryText(); else void navigation.enterVoice(); }} /></View> : null}
        </ConversationScreen> : null}
        {state.surface === "chats" ? <ChatsScreen conversations={conversations} activeId={state.identity.conversationId}
          brainLabel={brainLabel} onClose={() => void navigation.open("conversation")} onNew={() => void newConversation()}
          onSelect={id => void selectConversation(id)} onBrain={() => void navigation.open("brain")} /> : null}
        {state.surface === "brain" ? <BrainScreen memories={memories} onClose={() => void navigation.open("conversation")}
          onAdd={draft => updateBrain(() => brain.add(draft))} onEdit={(id, draft) => updateBrain(() => brain.edit(id, draft))}
          onDelete={id => updateBrain(() => brain.remove(id))} onPin={(id, pinned) => updateBrain(() => brain.pin(id, pinned))} /> : null}
        {state.surface === "voice" ? <VoiceScreen phase={voice.phase} wanted={voice.wanted} persona={getVoicePersona(preference.activeId)}
          unavailable={voice.error === "native_capture_required"}
          reducedMotion={reducedMotion} transcript={voice.partial || (voice.turns.at(-1)?.input === "voice" ? voice.turns.at(-1)?.user ?? "" : "")}
          error={voice.error ? voiceErrorCopy(voice.error) : undefined} onEnd={() => void navigation.open("conversation")} onRetry={() => void voice.start()}>
          {location}
          {voice.phase === "listening" && ["failed", "partial", "cancelled"].includes(voice.turns.at(-1)?.delivery ?? "")
            ? <QuietButton label="Play reply again" onPress={voice.retryDelivery} /> : null}
        </VoiceScreen> : null}
      </View>
    </KeyboardAvoidingView>
    {actions ? <ProductSheet title="Conversation actions" onClose={() => setActions(false)}>
      <QuietButton label="Your Brain" onPress={() => { setActions(false); void navigation.open("brain"); }} />
      <QuietButton label="Choose Jarvis voice" disabled={blocked} onPress={() => void openVoiceLab()} />
      {DIAGNOSTICS_ENABLED ? <QuietButton label="Open Diagnostics" onPress={() => { setActions(false); setDiagnostics(true); }} /> : null}
      <QuietButton label="Sign out" onPress={() => void signOut()} />
    </ProductSheet> : null}
    {diagnostics && DIAGNOSTICS_ENABLED ? <ProductDiagnostics voice={voice} onClose={() => setDiagnostics(false)} onTesting={setTesting} /> : null}
    {error ? <ProductSheet title="Conversation unavailable" onClose={() => setError("")}><Text accessibilityRole="alert" style={styles.note}>{error}</Text></ProductSheet> : null}
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  note: { color: product.muted, fontSize: 13, lineHeight: 20 },
  error: { color: product.error, fontSize: 14, lineHeight: 21 },
  errorBox: { gap: 12 },
});
