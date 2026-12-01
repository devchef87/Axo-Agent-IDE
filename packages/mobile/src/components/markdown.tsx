import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Linking, Pressable, ScrollView, View, type TextStyle } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Text } from './text.tsx';
import { marked, type Token, type Tokens } from 'marked';
import { C, mono, TYPE } from '../theme.ts';

// A small Markdown renderer for agent replies, built on marked's lexer: no WebView, no native module.
// Reads like a document: body 16 at 1.5, headings near body size (18 / 17 / 16) with weight 600 for hierarchy.
// Covers GFM blocks (headings, lists with task boxes, code, tables, quotes, rules); raw HTML shows as dim text.

const SIZE = TYPE.body;
const em = (n: number) => Math.round(n * SIZE * 10) / 10;
const BASE: TextStyle = { color: C.body, fontSize: SIZE, lineHeight: TYPE.bodyLine, fontWeight: '400' };
const HEADING: Record<number, number> = { 1: 18, 2: 17 };
// marked's lexer HTML-escapes text and codespans; decode the common entities back for display.
const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m);

/** Renders Markdown as native Text/View. Falls back to the raw text if the lexer throws. Memoised on `text`. */
export const Markdown = memo(function Markdown({ text, color }: { text: string; color?: string }) {
  const tokens = useMemo(() => {
    try { return marked.lexer(text, { gfm: true }); } catch { return null; }
  }, [text]);
  const base = color ? { ...BASE, color } : BASE;
  if (!tokens) return <Text style={base}>{text}</Text>;
  return <View>{blocks(tokens, base, 'r')}</View>;
});

/** Space above a block, given what came before it (desktop margins collapse the same way). */
function gapBefore(type: string, prev: string | null, tight = false): number {
  if (prev === null) return 0;
  if (type === 'heading') return em(1.25);
  if (prev === 'heading') return em(0.4);
  if (tight) return em(0.4);
  if (type === 'code' || type === 'table' || prev === 'code' || prev === 'table') return em(0.9);
  if (type === 'hr' || prev === 'hr') return em(1);
  return em(0.75);
}

/**
 * Block tokens to views. Consecutive inline tokens are buffered and flushed as one paragraph. `tight` is set inside
 * list items, where blocks sit closer together.
 */
function blocks(tokens: Token[], base: TextStyle, key: string, tight = false): ReactNode[] {
  const out: ReactNode[] = [];
  let prev: string | null = null;
  let inline: Token[] = [];
  const push = (type: string, node: (mt: number) => ReactNode) => {
    out.push(node(gapBefore(type, prev, tight)));
    prev = type;
  };
  const flush = () => {
    if (!inline.length) return;
    const k = `${key}-i${out.length}`;
    const toks = inline;
    inline = [];
    push('paragraph', (mt) => <Text key={k} style={[base, { marginTop: mt }]}>{inlines(toks, base, k)}</Text>);
  };
  tokens.forEach((t, i) => {
    const k = `${key}-${i}`;
    switch (t.type) {
      case 'space': flush(); break;
      case 'paragraph':
        flush();
        push('paragraph', (mt) => <Text key={k} style={[base, { marginTop: mt }]}>{inlines((t as Tokens.Paragraph).tokens, base, k)}</Text>);
        break;
      case 'heading': {
        flush();
        const h = t as Tokens.Heading;
        const size = HEADING[h.depth] ?? SIZE;
        const style: TextStyle = { ...base, fontSize: size, lineHeight: Math.round(size * 1.4), fontWeight: '600', color: C.primary };
        push('heading', (mt) => <Text key={k} style={[style, { marginTop: mt }]}>{inlines(h.tokens, style, k)}</Text>);
        break;
      }
      case 'code': {
        flush();
        const c = t as Tokens.Code;
        push('code', (mt) => <CodeBlock key={k} code={c.text} lang={c.lang} marginTop={mt} />);
        break;
      }
      case 'blockquote':
        flush();
        push('blockquote', (mt) => (
          <View key={k} style={{ marginTop: mt, borderLeftWidth: 2, borderLeftColor: C.border, paddingLeft: em(0.8), opacity: 0.85 }}>
            {blocks((t as Tokens.Blockquote).tokens, base, k)}
          </View>
        ));
        break;
      case 'list': {
        flush();
        const l = t as Tokens.List;
        const start = typeof l.start === 'number' ? l.start : 1;
        push('list', (mt) => (
          <View key={k} style={{ marginTop: mt }}>
            {l.items.map((item, n) => {
              const bullet = item.task ? (item.checked ? '☑' : '☐') : l.ordered ? `${start + n}.` : '•';
              return (
                <View key={n} style={{ flexDirection: 'row', marginTop: n === 0 ? 0 : em(0.4) }}>
                  <Text style={[base, { width: em(l.ordered ? 1.6 : 1.2), color: C.muted, textAlign: l.ordered ? 'right' : 'center', marginRight: em(0.35) }]}>{bullet}</Text>
                  <View style={{ flex: 1 }}>{blocks(item.tokens.filter((x) => x.type !== 'checkbox'), base, `${k}-${n}`, true)}</View>
                </View>
              );
            })}
          </View>
        ));
        break;
      }
      case 'hr':
        flush();
        push('hr', (mt) => <View key={k} style={{ marginTop: mt, height: 1, backgroundColor: C.border }} />);
        break;
      case 'table': {
        flush();
        const tb = t as Tokens.Table;
        const fs = em(0.92);
        const cell = (c: Tokens.TableCell, n: number, head: boolean) => (
          <View key={n} style={{ minWidth: 84, maxWidth: 240, paddingHorizontal: em(0.6), paddingVertical: em(0.3), borderRightWidth: 1, borderColor: C.border }}>
            <Text style={[base, { fontSize: fs, lineHeight: Math.round(fs * 1.5) }, head && { fontWeight: '600', color: C.primary }]}>{inlines(c.tokens, base, `${k}-c${n}`)}</Text>
          </View>
        );
        push('table', (mt) => (
          <ScrollView key={k} horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: mt }}>
            <View style={{ borderWidth: 1, borderRightWidth: 0, borderColor: C.border }}>
              <View style={{ flexDirection: 'row', backgroundColor: C.panel }}>{tb.header.map((c, n) => cell(c, n, true))}</View>
              {tb.rows.map((r, ri) => (
                <View key={ri} style={{ flexDirection: 'row', borderTopWidth: 1, borderColor: C.border }}>{r.map((c, n) => cell(c, n, false))}</View>
              ))}
            </View>
          </ScrollView>
        ));
        break;
      }
      case 'text': {
        // Block-level text (tight list items): render its inline tokens with neighbours.
        const tt = t as Tokens.Text;
        if (tt.tokens) inline.push(...tt.tokens); else inline.push(t);
        break;
      }
      case 'html':
        flush();
        push('paragraph', (mt) => <Text key={k} style={[base, { marginTop: mt, color: C.faint }]}>{(t as Tokens.HTML).text.trim()}</Text>);
        break;
      default:
        inline.push(t);
    }
  });
  flush();
  return out;
}

/** Inline tokens to nested Text. Spans repeat `base.fontWeight` so they keep the enclosing block's weight (e.g. inside a heading). */
function inlines(tokens: Token[] | undefined, base: TextStyle, key: string): ReactNode[] {
  if (!tokens) return [];
  return tokens.map((t, i) => {
    const k = `${key}-${i}`;
    switch (t.type) {
      case 'strong': return <Text key={k} style={{ fontWeight: '600', color: C.primary }}>{inlines((t as Tokens.Strong).tokens, base, k)}</Text>;
      case 'em': return <Text key={k} style={{ fontStyle: 'italic', fontWeight: base.fontWeight }}>{inlines((t as Tokens.Em).tokens, base, k)}</Text>;
      case 'del': return <Text key={k} style={{ textDecorationLine: 'line-through', fontWeight: base.fontWeight }}>{inlines((t as Tokens.Del).tokens, base, k)}</Text>;
      case 'codespan':
        return <Text key={k} style={{ fontFamily: mono, fontSize: 14, color: C.primary, backgroundColor: C.control }}>{`\u2009${decode((t as Tokens.Codespan).text)}\u2009`}</Text>;
      case 'link': {
        const l = t as Tokens.Link;
        return (
          <Text key={k} style={{ color: C.link, fontWeight: base.fontWeight, textDecorationLine: 'underline', textDecorationColor: 'rgba(185,195,255,0.4)' }}
            onPress={() => void Linking.openURL(l.href).catch(() => {})}>{inlines(l.tokens, base, k)}</Text>
        );
      }
      case 'image': return <Text key={k} style={{ color: C.dim, fontWeight: base.fontWeight }}>[{(t as Tokens.Image).text || 'image'}]</Text>;
      case 'br': return '\n';
      case 'text': {
        const tt = t as Tokens.Text;
        return tt.tokens ? <Text key={k} style={{ fontWeight: base.fontWeight }}>{inlines(tt.tokens, base, k)}</Text> : decode(tt.text);
      }
      case 'escape': return (t as Tokens.Escape).text;
      case 'html': return (t as Tokens.HTML).text;
      default: return 'text' in t && typeof t.text === 'string' ? decode(t.text) : '';
    }
  });
}

/** A code block: language label top-left, Copy top-right ("Copied ✓" for 2 s), code scrolling sideways. */
function CodeBlock({ code, lang, marginTop }: { code: string; lang?: string; marginTop: number }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = () => {
    void Clipboard.setStringAsync(code);
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  };
  return (
    <View style={{ marginTop, borderRadius: 12, backgroundColor: C.codeBg, borderWidth: 1, borderColor: 'rgba(52,51,54,0.5)', overflow: 'hidden' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 14, paddingRight: 4, height: 36 }}>
        <Text style={{ flex: 1, color: C.dim, fontSize: 12 }} numberOfLines={1}>{lang?.split(/\s/)[0] ?? ''}</Text>
        <Pressable onPress={copy} hitSlop={6} accessibilityLabel="Copy code"
          style={({ pressed }) => ({ paddingHorizontal: 10, height: 30, borderRadius: 15, justifyContent: 'center', backgroundColor: pressed ? C.hover : 'transparent' })}>
          <Text style={{ color: C.muted, fontSize: 12.5, fontWeight: '500' }}>{copied ? 'Copied ✓' : 'Copy'}</Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 12 }}>
        <Text style={{ fontFamily: mono, fontSize: 13.5, lineHeight: 20, color: C.body }}>{code}</Text>
      </ScrollView>
    </View>
  );
}
