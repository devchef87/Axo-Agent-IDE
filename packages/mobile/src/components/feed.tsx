import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Animated, Easing, FlatList, Image, Linking, Modal, Pressable, ScrollView, View,
  type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Feather, MaterialCommunityIcons, MaterialIcons } from '@expo/vector-icons';
import type { Agent, FeedItem } from '@axo/protocol';
import type { FeedState } from '../lib/store.ts';
import { activityOf, foldText, greeting, linksIn, senderOf, sentAgo, toChat, type ChatRow } from '../lib/feed.ts';
import { parseAttachments, sentPreviews } from '../lib/attachments.ts';
import { parseWatchMessage, type WatchNotice, type WatchTone } from '../lib/watch-msg.ts';
import { C, TYPE } from '../theme.ts';
import { Text } from './text.tsx';
import { Markdown } from './markdown.tsx';
import { showSheet } from './dialog.tsx';
import { REFRESH_REASON, useTick } from './ui.tsx';

/**
 * The chat, read like a document: your messages in bubbles, the agent's answers as plain full-width text.
 * No tool calls, no stats.
 *
 * Scrolling is yours. Opening a chat starts at the latest message. When you send, your message slides to the top
 * of the screen (blank space is added below it so it can get there) and the answer grows underneath; the page never
 * follows the stream. A ↓ button appears when you're more than 300pt from the end.
 */
const TOP = 8;          // gap above your message once it has slid to the top
const JUMP_AT = 300;

interface FeedCtx { selectText: (text: string) => void; now: number }
const Ctx = createContext<FeedCtx>({ selectText: () => {}, now: 0 });

type Row = ChatRow | { type: 'working'; id: string };
const WORKING: Row = { type: 'working', id: '__working' };
const isYou = (r: Row) => r.type === 'item' && r.item.kind === 'user' && senderOf(r.item.author) === 'you';

export function Feed({ feed, agent, onLoadOlder, bottomInset = 0 }: { feed: FeedState; agent: Agent; onLoadOlder: () => void; bottomInset?: number }) {
  const list = useRef<FlatList<Row>>(null);
  const rows = useMemo(() => toChat(feed.items, feed.drafts), [feed.items, feed.drafts]);
  const working = agent.status === 'working' || agent.status === 'starting';
  const last = rows.at(-1);
  const showWorking = working && last?.type !== 'draft';
  const data = useMemo<Row[]>(() => (showWorking ? [...rows, WORKING] : rows), [rows, showWorking]);
  const tool = useMemo(() => feed.items.findLast((i) => i.kind === 'tool' && i.status === 'running'), [feed.items]);
  const activity = agent.status === 'starting' ? 'Starting' : activityOf(tool?.kind === 'tool' ? tool.tool : undefined);

  // What was already here when the chat opened. A message of yours that isn't, you just sent.
  const initial = useRef<Set<string> | null>(null);
  if (feed.loaded && !initial.current) initial.current = new Set(rows.map((r) => r.id));
  const anchorIdx = data.findLastIndex(isYou);
  const anchor = anchorIdx >= 0 && !initial.current?.has(data[anchorIdx].id) ? data[anchorIdx].id : null;

  // Heights of the rows from your new message down, to size the blank space under them.
  const heights = useRef(new Map<string, number>()).current;
  const tail = useRef(new Set<string>());
  tail.current = new Set(anchor ? data.slice(anchorIdx).map((r) => r.id) : []);
  const [, remeasure] = useState(0);
  const measure = useCallback((id: string, h: number) => {
    if (heights.get(id) === h) return;
    heights.set(id, h);
    if (tail.current.has(id)) remeasure((n) => n + 1);
  }, [heights]);
  const [viewH, setViewH] = useState(0);
  const padBottom = bottomInset + 16;
  const tailH = [...tail.current].reduce((s, id) => s + (heights.get(id) ?? 0), 0);
  const spacer = anchor && viewH ? Math.max(0, viewH - TOP - padBottom - tailH) : 0;

  // Scroll state, for the jump button and keyboard handling.
  const pos = useRef({ y: 0, content: 0, view: 0 });
  const [far, setFar] = useState(false);
  const updateFar = useCallback(() => {
    const { y, content, view } = pos.current;
    setFar(content - y - view > JUMP_AT);
  }, []);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const n = e.nativeEvent;
    pos.current = { y: n.contentOffset.y, content: n.contentSize.height, view: n.layoutMeasurement.height };
    updateFar();
  }, [updateFar]);

  // Open at the latest message: keep pinning to the end while the first layout settles, until you touch it.
  const [ready, setReady] = useState(false);
  const settling = useRef(true);
  useEffect(() => {
    if (!feed.loaded) return;
    const t = setTimeout(() => { settling.current = false; setReady(true); }, 700);
    return () => clearTimeout(t);
  }, [feed.loaded]);
  const onContentSizeChange = useCallback((_: number, h: number) => {
    pos.current.content = h;
    if (settling.current) {
      list.current?.scrollToEnd({ animated: false });
      setReady(true);
    }
    updateFar();
  }, [updateFar]);

  // On send: once your message is measured and the space under it sized, slide it to the top.
  const jumped = useRef<string | null>(null);
  const anchorMeasured = !!anchor && heights.has(anchor);
  useEffect(() => {
    if (!anchor || !anchorMeasured || jumped.current === anchor) return;
    jumped.current = anchor;
    const t = setTimeout(() => list.current?.scrollToEnd({ animated: true }), 40);
    return () => clearTimeout(t);
  }, [anchor, anchorMeasured, spacer]);

  // Keyboard or composer grew: if you were reading the end, keep the end in view.
  const prevInset = useRef(bottomInset);
  useEffect(() => {
    const { y, content, view } = pos.current;
    if (bottomInset > prevInset.current && content - y - view < 120) {
      requestAnimationFrame(() => list.current?.scrollToEnd({ animated: true }));
    }
    prevInset.current = bottomInset;
  }, [bottomInset]);

  const [selecting, setSelecting] = useState<string | null>(null);
  // One clock for every message's "5 min ago", ticking every 30 s; only the stamps re-render.
  const tick = useTick(true, 30_000);
  const ctx = useMemo<FeedCtx>(() => ({ selectText: setSelecting, now: Date.now() }), [tick]); // eslint-disable-line react-hooks/exhaustive-deps

  // The answer still being written (after the last non-answer row) gets no copy/sources until the turn ends.
  const openFrom = working ? data.findLastIndex((r) => r.type === 'item' && r.item.kind !== 'text') + 1 : data.length;
  const render = useCallback(({ item, index }: { item: Row; index: number }) => (
    <View onLayout={(e: LayoutChangeEvent) => measure(item.id, e.nativeEvent.layout.height)}>
      {item.type === 'working' ? <Working activity={activity} />
        : <RowView row={item} settled={index < openFrom} />}
    </View>
  ), [measure, activity, openFrom]);

  if (!feed.loaded) {
    return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={C.dim} /></View>;
  }
  if (!rows.length && !working) return <Empty bottomInset={bottomInset} />;
  return (
    <Ctx.Provider value={ctx}>
      <View style={{ flex: 1 }} onLayout={(e) => setViewH(e.nativeEvent.layout.height)}>
        <FlatList
          ref={list}
          style={{ opacity: ready ? 1 : 0 }}
          data={data}
          keyExtractor={(r) => r.id}
          renderItem={render}
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: TOP, paddingBottom: padBottom }}
          ListFooterComponent={<View style={{ height: spacer }} />}
          ListHeaderComponent={feed.loadingOlder ? <ActivityIndicator color={C.dim} style={{ marginVertical: 12 }} /> : undefined}
          // Older pages load above without moving what you're reading.
          maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
          onStartReached={ready && feed.hasMore ? onLoadOlder : undefined}
          onStartReachedThreshold={0.5}
          onScroll={onScroll}
          onScrollBeginDrag={() => { settling.current = false; }}
          onContentSizeChange={onContentSizeChange}
          scrollEventThrottle={32}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          initialNumToRender={Math.max(20, data.length)}
          maxToRenderPerBatch={10}
          windowSize={21}
        />
        <JumpButton visible={far} bottom={bottomInset + 10} onPress={() => list.current?.scrollToEnd({ animated: true })} />
      </View>
      <SelectText text={selecting} onClose={() => setSelecting(null)} />
    </Ctx.Provider>
  );
}

const RowView = memo(function RowView({ row, settled }: { row: ChatRow; settled: boolean }) {
  if (row.type === 'thinking') return <Thinking text={row.text} live={row.live} continued={row.continued} />;
  if (row.type === 'draft') return <Answer text={row.text} continued={row.continued} />;
  const item = row.item;
  switch (item.kind) {
    case 'user': return <UserMessage item={item} />;
    case 'text': return <Answer text={item.text} ts={item.ts} continued={row.continued} answer={settled ? row.answer : undefined} />;
    case 'system': return <SystemLine item={item} />;
    case 'turn': return <TurnNotice item={item} />;
    case 'rotation': return <RotationDivider item={item} />;
    default: return null;
  }
});

function copy(text: string) {
  void Clipboard.setStringAsync(text);
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
}

/** Long-press: Copy or Select text. Messages aren't selectable inline. */
function useLongPress(text: string) {
  const { selectText } = useContext(Ctx);
  return () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    showSheet([
      { label: 'Copy', icon: 'copy', onPress: () => copy(text) },
      { label: 'Select text', icon: 'type', onPress: () => selectText(text) },
    ]);
  };
}

function UserMessage({ item }: { item: Extract<FeedItem, { kind: 'user' }> }) {
  const who = senderOf(item.author);
  const onLongPress = useLongPress(item.text);
  if (who === 'you') {
    const { text, paths } = parseAttachments(item.text);
    return (
      <View style={{ alignItems: 'flex-end', marginLeft: 56, marginTop: 20, marginBottom: 4 }}>
        {paths.length > 0 && <SentFiles paths={paths} />}
        {!!text && (
          <Pressable onLongPress={onLongPress} style={{ backgroundColor: C.control, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 10 }}>
            <FoldedText text={text} color={C.primary} size={TYPE.bubble} lineHeight={TYPE.bubbleLine} />
          </Pressable>
        )}
        <Stamp ts={item.ts} style={{ marginTop: 5, marginRight: 6 }} />
      </View>
    );
  }
  // Watch and schedule wake-ups and Axo notices are written for the agent: one quiet line, full text on tap.
  const notice = parseWatchMessage(item.text, item.author);
  if (notice) return <QuietLine icon={item.author === 'schedule' ? 'calendar' : 'eye'} kind={item.author === 'schedule' ? 'Scheduled' : 'Watch'} notice={notice} text={item.text} />;
  if (who === 'axo') {
    const first = item.text.split('\n').find((l) => l.trim())?.replace(/^\[|\]$/g, '') ?? 'Notice';
    return <QuietLine icon="info" kind="Axo" notice={{ label: first, tone: 'ok', detail: '' }} text={item.text} />;
  }
  // Another agent (InnerChat): no bubble, a quiet label.
  return (
    <Pressable onLongPress={onLongPress} style={{ marginTop: 20, marginBottom: 4 }}>
      <Text style={{ color: C.dim, fontSize: 12, fontWeight: '500', marginBottom: 4 }}>{item.author}</Text>
      <FoldedText text={item.text} color={C.muted} size={15} lineHeight={22} />
    </Pressable>
  );
}

const TONE: Record<WatchTone, string> = { ok: C.dim, met: C.dim, scheduled: C.dim, failed: C.danger, timeout: C.warning, lost: C.warning };

/** e.g. 👁 Watch "apk build" · exit 0 — small and grey (red on failure, amber on timeout). Tap for the full message. */
function QuietLine({ icon, kind, notice, text }: { icon: 'eye' | 'calendar' | 'info'; kind: string; notice: WatchNotice; text: string }) {
  const [open, setOpen] = useState(false);
  const tone = TONE[notice.tone];
  return (
    <View style={{ marginTop: 14 }}>
      <Pressable onPress={() => setOpen(!open)} hitSlop={6} accessibilityRole="button" accessibilityState={{ expanded: open }}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', maxWidth: '100%', minHeight: 28, marginLeft: -6, paddingHorizontal: 6, borderRadius: 14, backgroundColor: pressed ? C.hover : 'transparent' })}>
        <Feather name={icon} size={12} color={tone} />
        <Text style={{ color: tone, fontSize: 12.5 }}>{kind}</Text>
        <Text style={{ color: C.dim, fontSize: 12.5, flexShrink: 1 }} numberOfLines={1}>{kind === 'Watch' ? `"${notice.label}"` : notice.label}</Text>
        {!!notice.detail && <Text style={{ color: tone, fontSize: 12.5 }}>· {notice.detail}</Text>}
        <MaterialIcons name={open ? 'expand-less' : 'expand-more'} size={15} color={C.dim} />
      </Pressable>
      {open && (
        <ScrollView nestedScrollEnabled style={{ maxHeight: 320, marginTop: 6, borderRadius: 12, backgroundColor: C.codeBg }} contentContainerStyle={{ padding: 12 }}>
          <Text selectable style={{ color: C.dim, fontSize: 12, lineHeight: 18, fontFamily: 'monospace' }}>{text}</Text>
        </ScrollView>
      )}
    </View>
  );
}

/** Attachments above your bubble: photos you sent from this phone as thumbnails, anything else by name. */
function SentFiles({ paths }: { paths: string[] }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6, marginBottom: 6 }}>
      {paths.map((p) => {
        const uri = sentPreviews.get(p);
        return uri ? (
          <Image key={p} source={{ uri }} style={{ width: 120, height: 120, borderRadius: 14, backgroundColor: C.control }} />
        ) : (
          <View key={p} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: 240, borderRadius: 14, backgroundColor: C.control, paddingHorizontal: 12, paddingVertical: 9 }}>
            <Feather name="file" size={15} color={C.muted} />
            <Text style={{ color: C.primary, fontSize: 14, flexShrink: 1 }} numberOfLines={1}>{p.split('/').at(-1)}</Text>
          </View>
        );
      })}
    </View>
  );
}

/** Long plain text (a pasted log, say) folded to its first lines with "Show all N lines". */
function FoldedText({ text, color, size, lineHeight }: { text: string; color: string; size: number; lineHeight: number }) {
  const [open, setOpen] = useState(false);
  const folded = foldText(text);
  return (
    <View>
      <Text style={{ color, fontSize: size, lineHeight }}>{folded && !open ? folded.head : text}</Text>
      {folded && (
        <Pressable onPress={() => setOpen(!open)} hitSlop={10} style={{ marginTop: 6 }}>
          <Text style={{ color: C.muted, fontSize: 13, fontWeight: '500' }}>{open ? 'Show less' : `Show all ${folded.totalLines} lines`}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** An answer: plain full-width markdown. The answer's last reply, once finished, gets copy and sources below it. */
/** Each message is stamped with when it was sent; the answer's last one also gets copy and sources beside it. */
function Answer({ text, ts, continued, answer }: { text: string; ts?: number; continued: boolean; answer?: string }) {
  const onLongPress = useLongPress(text);
  return (
    <View style={{ marginTop: continued ? 14 : 20 }}>
      <Pressable onLongPress={onLongPress}>
        <Markdown text={text} />
      </Pressable>
      {answer !== undefined ? <AnswerActions text={answer} ts={ts} />
        : ts !== undefined && <Stamp ts={ts} style={{ marginTop: 6 }} />}
    </View>
  );
}

/** "just now", "5 min ago", "3 h ago", "Yesterday 4:12 PM", "Nov 28, 4:12 PM". */
function Stamp({ ts, style }: { ts: number; style?: object }) {
  const { now } = useContext(Ctx);
  return <Text style={[{ color: C.dim, fontSize: 12, lineHeight: 16 }, style]}>{sentAgo(ts, now)}</Text>;
}

function AnswerActions({ text, ts }: { text: string; ts?: number }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const links = useMemo(() => linksIn(text), [text]);
  const sources = () => showSheet(links.map((url) => ({
    label: url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60),
    icon: 'external-link' as const,
    onPress: () => void Linking.openURL(url).catch(() => {}),
  })), 'Sources');
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4, marginLeft: -8 }}>
      {ts !== undefined && <Stamp ts={ts} style={{ marginLeft: 8, marginRight: 2 }} />}
      <Pressable onPress={() => { copy(text); setCopied(true); }} hitSlop={6} accessibilityLabel="Copy answer"
        style={({ pressed }) => ({ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? C.hover : 'transparent' })}>
        <MaterialIcons name={copied ? 'check' : 'content-copy'} size={18} color={C.dim} />
      </Pressable>
      {links.length > 0 && (
        <Pressable onPress={sources} accessibilityLabel={`${links.length} sources`}
          style={({ pressed }) => ({ height: 30, paddingHorizontal: 12, borderRadius: 15, borderWidth: 1, borderColor: C.border, justifyContent: 'center', backgroundColor: pressed ? C.hover : 'transparent' })}>
          <Text style={{ color: C.muted, fontSize: 13, fontWeight: '500' }}>Sources · {links.length}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** Reasoning: one quiet folded row, "Thinking…" while it streams, "Thought process" after. */
function Thinking({ text, live, continued }: { text: string; live?: boolean; continued: boolean }) {
  const [open, setOpen] = useState(false);
  const opacity = useBreath(!!live);
  return (
    <View style={{ marginTop: continued ? 10 : 20 }}>
      <Pressable onPress={() => setOpen(!open)} hitSlop={8} accessibilityRole="button" accessibilityState={{ expanded: open }}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', minHeight: 32 }}>
        <Animated.Text style={{ color: C.muted, fontSize: 14, opacity }}>{live ? 'Thinking…' : 'Thought process'}</Animated.Text>
        <MaterialIcons name={open ? 'expand-less' : 'expand-more'} size={18} color={C.muted} />
      </Pressable>
      {open && (
        <View style={{ borderLeftWidth: 2, borderLeftColor: C.border, paddingLeft: 12, marginTop: 4 }}>
          <Text style={{ color: C.dim, fontSize: 14, lineHeight: 21 }}>{text}</Text>
        </View>
      )}
    </View>
  );
}

/** The status line's pulse: 55% ↔ 100% over 1.1 s. */
function useBreath(active: boolean): Animated.Value {
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!active) { v.setValue(1); return; }
    const ease = Easing.inOut(Easing.cubic);
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(v, { toValue: 0.55, duration: 550, easing: ease, useNativeDriver: true }),
      Animated.timing(v, { toValue: 1, duration: 550, easing: ease, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [active, v]);
  return v;
}

/** Before text arrives: the sparkle and one line saying what the agent is doing. The line is replaced, never stacked. */
function Working({ activity }: { activity: string }) {
  const opacity = useBreath(true);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 20, minHeight: 28 }}>
      <Sparkle />
      <Animated.Text style={{ color: C.muted, fontSize: 15, opacity }}>{activity}…</Animated.Text>
    </View>
  );
}

/** Three four-point stars, each twinkling on its own rhythm. */
function Sparkle() {
  return (
    <View style={{ width: 24, height: 24 }}>
      <Star size={15} left={1} top={8} period={1300} />
      <Star size={9} left={14} top={1} period={1700} delay={250} />
      <Star size={6} left={17} top={14} period={1000} delay={500} />
    </View>
  );
}

function Star({ size, left, top, period, delay = 0 }: { size: number; left: number; top: number; period: number; delay?: number }) {
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const ease = Easing.inOut(Easing.cubic);
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(v, { toValue: 0.35, duration: period / 2, easing: ease, useNativeDriver: true }),
      Animated.timing(v, { toValue: 1, duration: period / 2, easing: ease, useNativeDriver: true }),
    ]));
    const t = setTimeout(() => loop.start(), delay);
    return () => { clearTimeout(t); loop.stop(); };
  }, [v, period, delay]);
  const scale = v.interpolate({ inputRange: [0.35, 1], outputRange: [0.75, 1] });
  return (
    <Animated.View style={{ position: 'absolute', left, top, opacity: v, transform: [{ scale }] }}>
      <MaterialCommunityIcons name="star-four-points" size={size} color={C.primary} />
    </Animated.View>
  );
}

function JumpButton({ visible, bottom, onPress }: { visible: boolean; bottom: number; onPress: () => void }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(v, { toValue: visible ? 1 : 0, duration: 160, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [visible, v]);
  return (
    <Animated.View pointerEvents={visible ? 'auto' : 'none'}
      style={{ position: 'absolute', bottom, alignSelf: 'center', opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }}>
      <Pressable onPress={onPress} accessibilityLabel="Jump to latest"
        style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? C.controlHover : C.tonal })}>
        <MaterialIcons name="arrow-downward" size={20} color={C.tonalFg} />
      </Pressable>
    </Animated.View>
  );
}

function Empty({ bottomInset }: { bottomInset: number }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, paddingBottom: 32 + bottomInset }}>
      <Text style={{ color: C.muted, fontSize: 24, lineHeight: 32, fontWeight: '400', textAlign: 'center' }}>
        {greeting()}{'\n'}What's on your mind?
      </Text>
    </View>
  );
}

/** Full-screen, selectable copy of a message. */
function SelectText({ text, onClose }: { text: string | null; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={text !== null} animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={{ flex: 1, backgroundColor: C.bg, paddingTop: insets.top }}>
        <View style={{ height: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 }}>
          <Pressable onPress={onClose} hitSlop={8} accessibilityLabel="Close"
            style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? C.hover : undefined })}>
            <MaterialIcons name="close" size={22} color={C.muted} />
          </Pressable>
          <Text style={{ color: C.primary, fontSize: 17, fontWeight: '600', marginLeft: 6 }}>Select text</Text>
        </View>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 24 + insets.bottom }}>
          <Text selectable style={{ color: C.body, fontSize: TYPE.body, lineHeight: TYPE.bodyLine }}>{text}</Text>
        </ScrollView>
      </View>
    </Modal>
  );
}

function SystemLine({ item }: { item: Extract<FeedItem, { kind: 'system' }> }) {
  const color = item.level === 'error' ? C.danger : item.level === 'warn' ? C.warning : C.dim;
  return <Text style={{ color, fontSize: 13, lineHeight: 19, marginTop: 14 }}>{item.text}</Text>;
}

/** Only turns that didn't finish normally show anything. */
function TurnNotice({ item }: { item: Extract<FeedItem, { kind: 'turn' }> }) {
  return (
    <Text style={{ color: item.isError ? C.danger : C.dim, fontSize: 13, marginTop: 10 }}>
      {item.isError ? 'Ended with an error' : 'Stopped'}
    </Text>
  );
}

/** Context refresh. Deliberately quiet. */
function RotationDivider({ item }: { item: Extract<FeedItem, { kind: 'rotation' }> }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 24, marginBottom: 4 }}>
      <View style={{ flex: 1, height: 1, backgroundColor: C.borderSubtle }} />
      <Text style={{ color: C.dim, fontSize: 12 }}>context refreshed · {REFRESH_REASON[item.reason] ?? item.reason}</Text>
      <View style={{ flex: 1, height: 1, backgroundColor: C.borderSubtle }} />
    </View>
  );
}

