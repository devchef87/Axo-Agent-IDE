import { createContext, memo, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Animated, FlatList, Pressable, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { Text } from './text.tsx';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import type { Agent, FeedItem } from '@axo/protocol';
import type { FeedState } from '../lib/store.ts';
import { activityOf, foldText, formatDuration, senderOf, timeAgo, toChat, type ChatRow } from '../lib/feed.ts';
import { C, HAIR, mono, TYPE } from '../theme.ts';
import { Feather } from '@expo/vector-icons';
import { Markdown } from './markdown.tsx';
import { REFRESH_REASON, usePulse, useTick } from './ui.tsx';

/**
 * The chat: messages only (no tool calls, no turn stats). An inverted FlatList, so it opens at the newest message.
 * Scrolling is yours: at the bottom it follows a streaming reply; scrolled up, nothing moves under you
 * (maintainVisibleContentPosition compensates for content growing below).
 */
interface FeedCtx {
  name: string; role: string;
  /** Replies at or after this were watched arriving, so they never auto-fold. */
  openedAt: number;
  /** Replies you expanded, kept across FlatList recycling. */
  expanded: Set<string>;
  /** Scroll so content that just grew by `dy` keeps its top where it was. */
  keepTop: (dy: number) => void;
}
const Ctx = createContext<FeedCtx>({ name: '', role: '', openedAt: 0, expanded: new Set(), keepTop: () => {} });

type Row = ChatRow | { type: 'working'; id: string };
const WORKING: Row = { type: 'working', id: '__working' };

export function Feed({ feed, agent, onLoadOlder, bottomInset = 0 }: { feed: FeedState; agent: Agent; onLoadOlder: () => void; bottomInset?: number }) {
  const list = useRef<FlatList<Row>>(null);
  const offset = useRef(0);
  const [openedAt] = useState(Date.now);
  const [expanded] = useState(() => new Set<string>());
  const keepTop = useCallback((dy: number) => {
    // Inverted: a larger offset scrolls toward older messages, which moves what's on screen down.
    if (dy > 0) list.current?.scrollToOffset({ offset: offset.current + dy, animated: false });
  }, []);
  const ctx = useMemo<FeedCtx>(() => ({ name: agent.name, role: agent.role, openedAt, expanded, keepTop }), [agent.name, agent.role, openedAt, expanded, keepTop]);
  const rows = useMemo(() => toChat(feed.items, feed.drafts), [feed.items, feed.drafts]);
  const working = agent.status === 'working' || agent.status === 'starting';
  const streaming = rows.at(-1)?.type === 'draft';
  const data = useMemo<Row[]>(() => {
    const r: Row[] = rows.slice().reverse();
    return working && !streaming ? [WORKING, ...r] : r;
  }, [rows, working, streaming]);
  const tool = useMemo(() => feed.items.findLast((i) => i.kind === 'tool' && i.status === 'running'), [feed.items]);
  const activity = activityOf(tool?.kind === 'tool' ? tool.tool : undefined);

  const render = useCallback(({ item }: { item: Row }) => (
    item.type === 'working' ? <Working agent={agent} activity={activity} /> : <RowView row={item} />
  ), [agent, activity]);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => { offset.current = e.nativeEvent.contentOffset.y; }, []);

  if (!feed.loaded) {
    return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={C.dim} /></View>;
  }
  if (!rows.length && !working) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, paddingBottom: 32 + bottomInset }}>
        <Text style={{ color: C.primary, fontSize: 16, fontWeight: '500', marginBottom: 4 }}>{agent.name} is ready.</Text>
        <Text style={{ color: C.dim, fontSize: 14 }}>Send the first instruction below.</Text>
      </View>
    );
  }
  return (
    <Ctx.Provider value={ctx}>
    <FlatList
      ref={list}
      inverted
      data={data}
      keyExtractor={(r) => r.id}
      renderItem={render}
      // Inverted, so paddingTop is the bottom: room for the floating composer.
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12 + bottomInset, paddingBottom: 12 }}
      // Hold what you're reading still as replies stream in below it; within 40pt of the bottom, follow the stream.
      maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 40 }}
      onScroll={onScroll}
      scrollEventThrottle={32}
      ListFooterComponent={feed.loadingOlder ? <ActivityIndicator color={C.dim} style={{ marginVertical: 12 }} /> : undefined}
      onEndReached={feed.hasMore ? onLoadOlder : undefined}
      onEndReachedThreshold={0.5}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      initialNumToRender={12}
      maxToRenderPerBatch={8}
      windowSize={11}
    />
    </Ctx.Provider>
  );
}

const RowView = memo(function RowView({ row }: { row: ChatRow }) {
  if (row.type === 'draft') return <AgentMessage continued={row.continued}><Reply id={row.id} text={row.text} streaming /></AgentMessage>;
  const item = row.item;
  switch (item.kind) {
    case 'user': return <UserMessage item={item} />;
    case 'text': return <AgentMessage ts={item.ts} continued={row.continued} copyText={item.text}><Reply id={item.id} text={item.text} ts={item.ts} /></AgentMessage>;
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

function UserMessage({ item }: { item: Extract<FeedItem, { kind: 'user' }> }) {
  const who = senderOf(item.author);
  if (who === 'you') {
    // Yours: a bubble on the right, so the conversation doesn't read as one wall of text.
    return (
      <View style={{ alignItems: 'flex-end', marginTop: 22, marginBottom: 10 }}>
        <Pressable onLongPress={() => copy(item.text)} style={{ maxWidth: '82%', backgroundColor: C.control, borderRadius: 8, borderBottomRightRadius: 3, paddingHorizontal: 14, paddingVertical: 9 }}>
          <FoldedText text={item.text} color={C.primary} size={TYPE.bubble} weight="500" />
        </Pressable>
      </View>
    );
  }
  // A watch result, an Axo notice, or another agent (InnerChat): left, labelled, with a rule.
  const label = who === 'watch' ? 'Watch' : who === 'axo' ? 'Axo' : item.author;
  const rule = who === 'watch' ? C.warning : C.borderStrong;
  return (
    <Pressable onLongPress={() => copy(item.text)} style={{ marginTop: 22, marginBottom: 10 }}>
      <Text style={{ color: C.faint, fontSize: 11, fontWeight: '600', letterSpacing: 0.66, textTransform: 'uppercase', marginBottom: 5 }}>{label}</Text>
      <View style={{ borderLeftWidth: HAIR, borderLeftColor: rule, paddingLeft: 12 }}>
        <FoldedText text={item.text} color={C.secondary} size={14.5} />
      </View>
    </Pressable>
  );
}

/** Long plain text folded to its first lines with "Show all N lines". Expanding keeps its top in place. */
function FoldedText({ text, color, size = 15, weight, mono: isMono }: { text: string; color: string; size?: number; weight?: '500'; mono?: boolean }) {
  const { keepTop } = useContext(Ctx);
  const [open, setOpen] = useState(false);
  const height = useRef(0);
  const growing = useRef(false);
  const folded = foldText(text);
  const onLayout = (e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    if (growing.current) { growing.current = false; keepTop(h - height.current); }
    height.current = h;
  };
  return (
    <View onLayout={onLayout}>
      <Text style={{ color, fontSize: size, lineHeight: Math.round(size * (isMono ? 1.5 : 1.6)), fontWeight: weight, letterSpacing: isMono ? 0 : size * 0.01, fontFamily: isMono ? mono : undefined }}>{folded && !open ? folded.head : text}</Text>
      {folded && <Toggle open={open} onPress={() => { growing.current = !open; setOpen(!open); }} closed={`Show all ${folded.totalLines} lines`} />}
    </View>
  );
}

function Toggle({ open, onPress, closed, opened = 'Show less' }: { open: boolean; onPress: () => void; closed: string; opened?: string }) {
  return (
    <Pressable onPress={onPress} hitSlop={10} style={({ pressed }) => ({ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 6, marginLeft: -6, paddingHorizontal: 6, height: 32, borderRadius: 4, backgroundColor: pressed ? C.hover : 'transparent' })}>
      <Feather name={open ? 'chevron-up' : 'chevron-down'} size={13} color={C.secondary} />
      <Text style={{ color: C.secondary, fontSize: 12.5, fontWeight: '500' }}>{open ? opened : closed}</Text>
    </Pressable>
  );
}

const FOLD_OVER = 520;   // px of rendered reply before it folds (desktop 440 at 14.5px; scaled to 16)
const FOLDED_TO = 300;

/**
 * A reply. Long ones that were already there when you opened the chat fold; one you watched stream in stays open,
 * so it never collapses under you when it finishes. Expanding keeps the reply's top where it was.
 */
function Reply({ id, text, ts, streaming }: { id: string; text: string; ts?: number; streaming?: boolean }) {
  const { openedAt, expanded, keepTop } = useContext(Ctx);
  const [foldable] = useState(() => !streaming && !(ts && (ts > 1e12 ? ts : ts * 1000) >= openedAt));
  const [tall, setTall] = useState(false);
  const [open, setOpen] = useState(() => expanded.has(id));
  const height = useRef(0);
  const growing = useRef(false);
  const onInner = (e: LayoutChangeEvent) => { if (foldable && !tall && e.nativeEvent.layout.height > FOLD_OVER) setTall(true); };
  const onOuter = (e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    if (growing.current) { growing.current = false; keepTop(h - height.current); }
    height.current = h;
  };
  const toggle = () => {
    if (open) expanded.delete(id);
    else { expanded.add(id); growing.current = true; }
    setOpen(!open);
  };
  const folded = tall && !open;
  return (
    <View onLayout={onOuter}>
      <View style={folded ? { maxHeight: FOLDED_TO, overflow: 'hidden' } : undefined}>
        <View onLayout={onInner}><Markdown text={text} /></View>
      </View>
      {folded && <Fade />}
      {tall && <Toggle open={open} onPress={toggle} closed="Show more" />}
    </View>
  );
}

/** Bottom fade on a folded reply: stacked bands of the body colour (no gradient library needed). */
function Fade() {
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 38, height: 56 }}>
      {[0.0, 0.15, 0.3, 0.45, 0.6, 0.72, 0.84, 0.94].map((o, i) => (
        <View key={i} style={{ flex: 1, backgroundColor: C.bg, opacity: o }} />
      ))}
    </View>
  );
}

/** An agent reply: name, role and time above, then the text. Back-to-back replies share the first one's header. */
function AgentMessage({ ts, copyText, continued, children }: { ts?: number; copyText?: string; continued?: boolean; children: ReactNode }) {
  const { name, role } = useContext(Ctx);
  useTick(!!ts && !continued, 30_000);
  return (
    <Pressable onLongPress={copyText ? () => copy(copyText) : undefined} style={{ marginTop: continued ? 4 : 20, marginBottom: 10 }}>
      {!continued && (
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginBottom: 7 }}>
          <Text style={{ color: C.primary, fontSize: 13.5, fontWeight: '500' }} numberOfLines={1}>{name}</Text>
          {!!role && <Text style={{ color: C.dim, fontSize: 12, flexShrink: 1 }} numberOfLines={1}>{role}</Text>}
          {!!ts && ts > 1e12 && <Text style={{ marginLeft: 'auto', color: C.dim, fontSize: 11.5 }}>{timeAgo(ts)}</Text>}
        </View>
      )}
      <View>{children}</View>
    </Pressable>
  );
}

function SystemLine({ item }: { item: Extract<FeedItem, { kind: 'system' }> }) {
  const color = item.level === 'error' ? C.danger : item.level === 'warn' ? C.warning : C.dim;
  return (
    <View style={{ marginVertical: 6, paddingLeft: 12, borderLeftWidth: HAIR, borderLeftColor: item.level === 'info' ? 'transparent' : color }}>
      <Text style={{ color, fontSize: 13, lineHeight: 20 }}>{item.text}</Text>
    </View>
  );
}

/** Only turns that didn't finish normally show anything. */
function TurnNotice({ item }: { item: Extract<FeedItem, { kind: 'turn' }> }) {
  return (
    <Text style={{ color: item.isError ? C.danger : C.warning, fontSize: 12.5, marginTop: 4, marginBottom: 12 }}>
      {item.isError ? 'Ended with an error' : 'Stopped'}
    </Text>
  );
}

/** Context refresh. Deliberately quiet. */
function RotationDivider({ item }: { item: Extract<FeedItem, { kind: 'rotation' }> }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 14 }}>
      <View style={{ flex: 1, height: HAIR, backgroundColor: C.border }} />
      <Text style={{ color: C.dim, fontSize: 11.5 }}>context refreshed · {REFRESH_REASON[item.reason] ?? item.reason}</Text>
      <View style={{ flex: 1, height: HAIR, backgroundColor: C.border }} />
    </View>
  );
}

function Dot({ delay }: { delay: number }) {
  const opacity = usePulse(true, delay);
  return <Animated.View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: C.working, opacity }} />;
}

function Working({ agent, activity }: { agent: Agent; activity: string }) {
  useTick(true);
  const elapsed = Date.now() - agent.lastActiveAt;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: 8 }}>
      <View style={{ flexDirection: 'row', gap: 4 }}>{[0, 200, 400].map((d) => <Dot key={d} delay={d} />)}</View>
      <Text style={{ color: C.dim, fontSize: 13 }}>{agent.status === 'starting' ? 'Starting…' : `${activity}…`}</Text>
      {elapsed > 3000 && <Text style={{ color: C.dim, fontSize: 13 }}>{formatDuration(Math.round(elapsed / 1000) * 1000)}</Text>}
    </View>
  );
}
