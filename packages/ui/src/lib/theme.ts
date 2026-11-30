// Theme preference (System / Light / Dark). Applied as data-theme on <html>; app.css
// holds the tokens. In Electron we also tell the main process so the native window
// background, traffic lights and native dialogs match.
import { create } from 'zustand';
import { bridge } from './bridge.ts';

export type ThemePref = 'system' | 'light' | 'dark';
/** Accent colour preset (app.css [data-accent]). indigo is the default; white is mono (white in dark, black in light). */
export type Accent = 'indigo' | 'blue' | 'cyan' | 'aqua' | 'green' | 'orange' | 'red' | 'pink' | 'white';
export const ACCENTS: { id: Accent; label: string; swatch: string }[] = [
  { id: 'indigo', label: 'Indigo', swatch: '#5446FA' },
  { id: 'blue', label: 'Blue', swatch: '#2563EB' },
  { id: 'cyan', label: 'Cyan', swatch: '#0E7490' },
  { id: 'aqua', label: 'Aqua', swatch: '#3AC2D0' },
  { id: 'green', label: 'Green', swatch: '#047857' },
  { id: 'orange', label: 'Orange', swatch: '#C2410C' },
  { id: 'red', label: 'Red', swatch: '#DC2626' },
  { id: 'pink', label: 'Pink', swatch: '#DB2777' },
  { id: 'white', label: 'White', swatch: '#F2F2F2' },
];
const ACCENT_KEY = 'axo.accent';
function readAccent(): Accent {
  const v = localStorage.getItem(ACCENT_KEY);
  return ACCENTS.some((a) => a.id === v) ? (v as Accent) : 'indigo';
}
export type Theme = 'light' | 'dark';

const KEY = 'axo.theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');

function readPref(): ThemePref {
  const v = localStorage.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}

const resolve = (pref: ThemePref): Theme => (pref === 'system' ? (media.matches ? 'dark' : 'light') : pref);

function apply(pref: ThemePref, theme: Theme): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.accent = readAccent();
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
  bridge?.setTheme?.(pref, bg);
}

interface ThemeState {
  pref: ThemePref;
  theme: Theme;
  accent: Accent;
  setPref(pref: ThemePref): void;
  setAccent(accent: Accent): void;
  cycle(): void;
}

export const useTheme = create<ThemeState>((set, get) => ({
  pref: readPref(),
  theme: resolve(readPref()),
  accent: readAccent(),
  setAccent(accent) {
    if (accent === 'indigo') localStorage.removeItem(ACCENT_KEY);
    else localStorage.setItem(ACCENT_KEY, accent);
    document.documentElement.dataset.accent = accent;
    set({ accent });
  },
  setPref(pref) {
    if (pref === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
    const theme = resolve(pref);
    set({ pref, theme });
    apply(pref, theme);
  },
  cycle() {
    const order: ThemePref[] = ['system', 'light', 'dark'];
    get().setPref(order[(order.indexOf(get().pref) + 1) % order.length]);
  },
}));

/** Call once before first render to avoid a flash of the wrong theme. */
export function initTheme(): void {
  const { pref, theme } = useTheme.getState();
  apply(pref, theme);
  // Follows the OS live. In Electron, switching back to System also flips nativeTheme,
  // which fires this once the main process catches up.
  media.addEventListener('change', () => {
    const s = useTheme.getState();
    if (s.pref !== 'system') return;
    const theme = resolve('system');
    useTheme.setState({ theme });
    apply('system', theme);
  });
  // Another window/tab changed the preference.
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) useTheme.getState().setPref(readPref());
    if (e.key === ACCENT_KEY) useTheme.getState().setAccent(readAccent());
  });
}
