// Axo Mobile root: providers, the pair-or-chat switch, and the chat screen (header, feed, composer, drawer).
// All data lives in the store (src/lib/store.ts); this file only wires it to the screen.
import { useCallback, useEffect, useState } from 'react';
import { AppState, BackHandler, Keyboard, Pressable, View } from 'react-native';
import { Text } from './src/components/text.tsx';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardProvider, KeyboardStickyView, useKeyboardState } from 'react-native-keyboard-controller';
import { feedKey, useAgent, useAxo } from './src/lib/store.ts';
import { Feed } from './src/components/feed.tsx';
import { Composer } from './src/components/composer.tsx';
import { Drawer } from './src/components/drawer.tsx';
import { PairScreen } from './src/components/pair-screen.tsx';
import { CreateSheet, type CreateTarget } from './src/components/create.tsx';
import { DialogHost } from './src/components/dialog.tsx';
import { STATUS_LABEL } from './src/components/ui.tsx';
import { C, HAIR } from './src/theme.ts';
import { MaterialIcons } from '@expo/vector-icons';

/** App entry: safe-area and keyboard providers, plus the one host for themed dialogs. */
export default function App() {
  return (
    <SafeAreaProvider>
      <KeyboardProvider>
        <StatusBar style="light" />
        <View style={{ flex: 1, backgroundColor: C.bg }}>
          <Root />
        </View>
        <DialogHost />
      </KeyboardProvider>
    </SafeAreaProvider>
  );
}

/** Waits for secure storage, then shows pairing (no servers yet, or Settings opened) or the chat. */
function Root() {
  const ready = useAxo((s) => s.ready);
  const paired = useAxo((s) => s.paired.length > 0);
  const [settings, setSettings] = useState(false);

  useEffect(() => { void useAxo.getState().init(); }, []);
  // Phone woke or the app came back: reconnect now rather than after the backoff.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') useAxo.getState().wake(); });
    return () => sub.remove();
  }, []);
  // Android back closes Settings instead of leaving the app.
  useEffect(() => {
    if (!settings) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setSettings(false); return true; });
    return () => sub.remove();
  }, [settings]);

  if (!ready) return null; // stored pairing not read yet; avoids flashing the pair screen
  if (!paired) return <PairScreen />;
  if (settings) return <PairScreen onDone={() => setSettings(false)} />;
  return <ChatScreen onSettings={() => setSettings(true)} />;
}

/** One agent's chat. The drawer starts open when nothing is selected. */
function ChatScreen({ onSettings }: { onSettings: () => void }) {
  const insets = useSafeAreaInsets();
  const selected = useAxo((s) => s.selected);
  const agent = useAgent(selected);
  const node = useAxo((s) => (selected ? s.nodes[selected.nodeKey] : undefined));
  const feed = useAxo((s) => (selected ? s.feeds[feedKey(selected.nodeKey, selected.agentId)] : undefined));
  const [drawer, setDrawer] = useState(!selected);
  const [composerH, setComposerH] = useState(72); // measured; the feed pads its bottom by this so nothing hides under the pill
  const [create, setCreate] = useState<CreateTarget | null>(null);
  // Keyboard tracked natively (react-native-keyboard-controller): Android edge-to-edge never resizes the window.
  const kbHeight = useKeyboardState((k) => (k.isVisible ? k.height : 0));
  // A selection restored from storage has no feed in memory yet: load it.
  useEffect(() => {
    if (selected && !feed) useAxo.getState().select(selected);
  }, [selected, feed]);

  const closeDrawer = useCallback(() => setDrawer(false), []);
  const openSettings = useCallback(() => { setDrawer(false); onSettings(); }, [onSettings]);
  const offline = node?.status !== 'online';

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      {/* Header: same colour as the page, no divider or shadow. Menu left, new chat right, name centred. */}
      <View style={{ paddingTop: insets.top, backgroundColor: C.bg }}>
        <View style={{ height: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 }}>
          <IconButton icon="menu" label="Open menu" onPress={() => { Keyboard.dismiss(); setDrawer(true); }} />
          <View style={{ flex: 1, alignItems: 'center', paddingHorizontal: 8 }}>
            <Text style={{ color: C.primary, fontSize: 17, lineHeight: 22, fontWeight: '600' }} numberOfLines={1}>{agent?.name ?? 'Axo'}</Text>
            {agent && node && (
              <Text style={{ color: C.muted, fontSize: 12, lineHeight: 15 }} numberOfLines={1}>
                {offline ? node.name : `${STATUS_LABEL[agent.status]} · ${node.name}`}
              </Text>
            )}
          </View>
          {agent && selected && !offline
            ? <IconButton icon="edit-square" label="New agent" onPress={() => setCreate({ kind: 'agent', nodeKey: selected.nodeKey, projectId: agent.projectId, teamId: agent.teamId })} />
            : <View style={{ width: 48 }} />}
        </View>
        {/* Only when something's wrong. */}
        {selected && node && node.status !== 'online' && (
          <Text style={{ textAlign: 'center', paddingVertical: 6, fontSize: 13, color: node.status === 'connecting' ? C.muted : C.danger }}>
            {node.status === 'connecting' ? 'Reconnecting…' : node.status === 'unauthorized' ? 'Unpaired' : 'Offline'}
          </Text>
        )}
      </View>

      <View style={{ flex: 1 }}>
        {agent && selected ? (
          <>
            {agent.status === 'error' && agent.lastError && (
              <View style={{ backgroundColor: 'rgba(242,139,130,0.1)', paddingHorizontal: 16, paddingVertical: 9, borderBottomWidth: HAIR, borderBottomColor: 'rgba(242,139,130,0.35)' }}>
                <Text style={{ color: C.danger, fontSize: 13 }} numberOfLines={3}>{agent.lastError}</Text>
              </View>
            )}
            <View style={{ flex: 1 }}>
              <Feed
                feed={feed ?? { items: [], drafts: {}, hasMore: false, loaded: false, loadingOlder: false }}
                agent={agent}
                key={feedKey(selected.nodeKey, selected.agentId)}
                bottomInset={composerH + Math.max(0, kbHeight - insets.bottom)}
                onLoadOlder={() => void useAxo.getState().loadFeed(selected.nodeKey, selected.agentId, true)}
              />
            </View>
            {/* Composer: the chat scrolls up to the pill and stops there; below it (to the nav bar) is solid page. */}
            {/* Sticks to the top of the keyboard; with it closed, sits off the bottom edge. Opened offset drops
                the nav-bar padding, which the keyboard already covers. */}
            <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom + 4 }} pointerEvents="box-none"
              onLayout={(e) => setComposerH(e.nativeEvent.layout.height)}
              style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingBottom: insets.bottom + 10, backgroundColor: C.bg }}>
              <Composer
                agent={agent}
                disabled={offline}
                onSend={(t) => useAxo.getState().send(selected, t)}
                onStop={() => useAxo.getState().interrupt(selected)}
                onUpload={(files) => useAxo.getState().upload(selected, files)}
              />
            </KeyboardStickyView>
          </>
        ) : (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
            <Text style={{ color: C.muted, fontSize: 15, textAlign: 'center' }}>
              {selected && node?.status !== 'online' ? `Waiting for ${node?.name ?? 'the server'}…` : 'Open the menu and pick an agent.'}
            </Text>
          </View>
        )}
      </View>

      <Drawer open={drawer} onClose={closeDrawer} onPair={openSettings} onCreate={(t) => { setDrawer(false); setCreate(t); }} />
      <CreateSheet target={create} onClose={() => setCreate(null)} onCreatedAgent={(sel) => useAxo.getState().select(sel)} />
    </View>
  );
}


/** Round 48dp header button. */
function IconButton({ icon, label, onPress }: { icon: 'menu' | 'edit-square'; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} hitSlop={6} accessibilityLabel={label}
      style={({ pressed }) => ({ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? C.hover : undefined })}>
      <MaterialIcons name={icon} size={24} color={C.muted} />
    </Pressable>
  );
}
