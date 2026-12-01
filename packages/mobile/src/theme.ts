import { StyleSheet } from 'react-native';

// Axo dark theme: quiet and monochrome, so the conversation is the focus. Material 3 dark greys from seed #6C7BFF
// with the neutral variant, so everything reads as grey. Colour only where it means something (errors, working, links).
export const C = {
  bg: '#131416',            // page and header
  panel: '#1A1B1E',         // side drawer
  inset: '#2a2a2b',         // surfaceContainerHigh: composer pill
  elevated: '#202123',      // sheets, dialogs
  control: '#353436',       // surfaceContainerHighest: your bubble, inline code, buttons
  controlHover: '#414042',  // pressed buttons; disabled send
  hover: '#232427',         // pressed rows
  border: '#343336',
  borderSubtle: '#232326',
  borderStrong: '#929093',  // outline
  primary: '#e5e1e3',       // onSurface: text, headings
  secondary: '#e5e1e3',
  body: '#e5e1e3',          // reply text
  muted: '#c9c6c7',         // onSurfaceVariant: greeting, icons, subtitles
  faint: '#a9a6a8',
  dim: '#929093',           // roles, counts, timestamps
  dotSoft: '#3a393c',       // asleep agents, servers you're not in
  accent: '#e5e1e3',        // primary buttons are white in dark mode: no coloured brand accent
  accentHover: '#c9c6c7',
  accentFg: '#131416',
  accentText: '#ffffff',    // the selected agent in the drawer
  working: '#b9c3ff',       // status dots: a working agent is the one place a hint of colour helps
  link: '#b9c3ff',          // M3 primary from the seed
  codeBg: '#1E1F22',
  tonal: '#46464f',         // secondaryContainer: jump-to-latest
  tonalFg: '#e3e1ec',
  sendOff: '#414041',       // disabled send button
  sendOffFg: '#7f7d7f',
  success: '#81c995',
  warning: '#fdd663',
  danger: '#f2b8b5',
  overlay: 'rgba(0,0,0,0.6)',
} as const;

export const mono = 'monospace';

/** Crisp 1-physical-pixel lines for dividers and rules. */
export const HAIR = StyleSheet.hairlineWidth;

/** Phone type scale (system Roboto). Body 16 at 1.5; headings stay near body size and use weight. */
export const TYPE = {
  body: 16,
  bodyLine: 24,
  bubble: 16,
  bubbleLine: 22,
} as const;
