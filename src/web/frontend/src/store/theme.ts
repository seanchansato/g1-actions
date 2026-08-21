/**
 * Light / dark theme state.
 *
 * The palette itself lives in src/index.css as CSS custom properties: `:root`
 * holds the light values, `html.dark` overrides them with the dark ones. All
 * this store does is own the "dark" class on <html> and persist the choice.
 *
 * The same class is applied by an inline bootstrap script in index.html so the
 * first paint is already correct (no flash of the wrong theme); this module
 * re-applies it on load, which is a no-op when the script ran.
 */
import { create } from "zustand";

export type Theme = "light" | "dark";

const STORAGE_KEY = "om-theme";
const DEFAULT_THEME: Theme = "dark";

/** localStorage can throw (private mode, disabled storage) — never let it. */
function readStoredTheme(): Theme {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === "light" || raw === "dark" ? raw : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

function persistTheme(theme: Theme): void {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    /* storage unavailable — the theme still applies for this session */
  }
}

function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

interface ThemeState {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
}

export const useThemeStore = create<ThemeState>((set, get) => ({
  theme: readStoredTheme(),
  setTheme: (theme) => {
    if (get().theme === theme) return;
    applyTheme(theme);
    persistTheme(theme);
    set({ theme });
  },
  toggleTheme: () => get().setTheme(get().theme === "dark" ? "light" : "dark"),
}));

// Keep the DOM in sync with the stored value even if the bootstrap script was
// stripped or failed.
applyTheme(useThemeStore.getState().theme);
