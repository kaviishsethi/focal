// Light (Wealthsimple editorial) / Dark (True Black #000000) theme state.
// Persists in localStorage ("focal-theme"), syncs <html data-theme> and <meta name="theme-color">,
// and notifies React components and Canvas renderers via useSyncExternalStore + a window event.
import { useSyncExternalStore } from "react";
import markDark from "../../../docs/brand/focal-mark-mid.svg";
import markLight from "../../../docs/brand/focal-mark-mid-light.svg";

export type Theme = "light" | "dark";

const KEY = "focal-theme";
const listeners = new Set<() => void>();

export function getTheme(): Theme {
  if (typeof document === "undefined") return "light";
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function setTheme(next: Theme): void {
  if (typeof document === "undefined") return;
  if (next === "dark") {
    document.documentElement.dataset.theme = "dark";
  } else {
    delete document.documentElement.dataset.theme;
  }
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = next === "dark" ? "#000000" : "#FCFCFC";
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Private browsing or storage blocked; keep in-memory DOM attribute.
  }
  for (const fn of listeners) fn();
  window.dispatchEvent(new CustomEvent("focal-theme", { detail: next }));
}

export function toggleTheme(): Theme {
  const next: Theme = getTheme() === "dark" ? "light" : "dark";
  setTheme(next);
  return next;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, getTheme, () => "light");
}

/** Returns the theme-matched focal dot-iris mark (Dune on light, White Smoke on True Black). */
export function useFocalMark(): string {
  return useTheme() === "dark" ? markDark : markLight;
}
