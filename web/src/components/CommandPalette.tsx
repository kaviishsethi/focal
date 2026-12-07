// The dashboard's command menu (⌘K or Ctrl+K anywhere, "/" when not typing): one field over everything the dashboard
// can open — its pages, live markets, the member's positions and agents — filtered as you type, ↑/↓ to move, Enter to
// open, Esc to close. Anything three characters or longer can also become a belief: the last option hands the words
// to the portfolio builder. It is a modal dialog with a combobox and a listbox (WAI-ARIA's pattern), renders nothing
// while closed, and gives focus back to whatever had it. It arrives on a spring over a blurred scrim and leaves in a
// quick fade, inert while it goes; a lit pill glides to whichever option is active. Under reduced motion it simply
// appears and disappears.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { canMove, EASE_OUT, SPRING_UI } from "../lib/motion.ts";

export interface PaletteItem {
  id: string;
  /** The heading it sits under: "Pages", "Markets", "Your positions", "Agents". */
  group: string;
  label: string;
  /** A quiet figure on the right: a price, a status. */
  hint?: string;
  /** More words that should find it (a full name, a class). */
  keywords?: string;
  icon?: ReactNode;
  run: () => void;
}

/** Toggles on ⌘K / Ctrl+K anywhere; opens on "/" when focus isn't in a field. */
export function useCommandShortcut(open: boolean, setOpen: (open: boolean) => void) {
  const state = useRef({ open, setOpen });
  state.current = { open, setOpen };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { open, setOpen } = state.current;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(!open);
        return;
      }
      if (e.key !== "/" || open || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** How well `q` finds an item: 3 a label prefix, 2 a word prefix, 1 anywhere in its words, 0 not at all. */
function score(item: PaletteItem, q: string): number {
  if (!q) return 1;
  const label = item.label.toLowerCase();
  if (label.startsWith(q)) return 3;
  const words = `${label} ${(item.keywords ?? "").toLowerCase()}`;
  if (words.split(/[\s·/,]+/).some((w) => w.startsWith(q))) return 2;
  return words.includes(q) ? 1 : 0;
}

/** The label with the first match of `q` marked. */
function marked(label: string, q: string): ReactNode {
  const at = q ? label.toLowerCase().indexOf(q) : -1;
  if (at < 0) return label;
  return (
    <>
      {label.slice(0, at)}
      <mark>{label.slice(at, at + q.length)}</mark>
      {label.slice(at + q.length)}
    </>
  );
}

const GROUP_LIMIT = 8;

export function CommandPalette(props: {
  open: boolean;
  onClose: () => void;
  items: readonly PaletteItem[];
  /** Builds a portfolio from the typed words. */
  onBelief: (belief: string) => void;
  /** A line under the results, e.g. that live markets are offline. */
  note?: string | null;
}) {
  const [moving] = useState(canMove);
  // Each opening is a fresh menu, so one reopened while the last is still leaving starts empty beside it.
  const opens = useRef(0);
  const was = useRef(false);
  if (props.open && !was.current) opens.current += 1;
  was.current = props.open;
  if (!moving) return props.open ? <Palette {...props} moving={false} /> : null;
  return <AnimatePresence>{props.open && <Palette key={opens.current} {...props} moving />}</AnimatePresence>;
}

function Palette({ onClose, items, onBelief, note, moving }: { onClose: () => void; items: readonly PaletteItem[]; onBelief: (belief: string) => void; note?: string | null; moving: boolean }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const back = useRef<Element | null>(null);
  const restore = useRef<() => void>(() => {});
  const present = useIsPresent();
  const ids = useId();

  const q = query.trim().toLowerCase();
  const belief = query.trim();
  const groups = useMemo(() => {
    const out = new Map<string, PaletteItem[]>();
    const ranked = items
      .map((item, i) => ({ item, i, s: score(item, q) }))
      .filter((r) => r.s > 0)
      .sort((a, b) => (q ? b.s - a.s : 0) || a.i - b.i);
    for (const { item } of ranked) {
      const group = out.get(item.group) ?? [];
      if (group.length < GROUP_LIMIT) group.push(item);
      out.set(item.group, group);
    }
    // Groups keep the order the caller gave them, whatever ranked first.
    const order = [...new Set(items.map((i) => i.group))];
    return order.filter((g) => out.has(g)).map((g) => ({ name: g, items: out.get(g)! }));
  }, [items, q]);
  const build: PaletteItem | null =
    belief.length >= 3 && belief.length <= 280
      ? { id: "build", group: "Build", label: `Build a portfolio from “${belief}”`, run: () => onBelief(belief) }
      : null;
  const flat = [...groups.flatMap((g) => g.items), ...(build ? [build] : [])];
  const current = flat.length ? Math.min(active, flat.length - 1) : -1;
  const optionId = (i: number) => `${ids}-o${i}`;

  useLayoutEffect(() => {
    back.current = document.activeElement;
    input.current?.focus();
    const box = dialog.current;
    let given = false;
    restore.current = () => {
      if (given) return;
      given = true;
      // A command that moved focus on purpose (into the builder's field, say) keeps it there.
      const now = document.activeElement;
      if (now && now !== document.body && !box?.contains(now)) return;
      const el = back.current as HTMLElement | null;
      if (el && el.isConnected && typeof el.focus === "function") el.focus();
      // Nothing to go back to (the page itself had focus): let go, as an unmounted field would, not stay in the fade.
      if (box?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    };
    return () => restore.current();
  }, []);

  // Focus goes back the moment the menu starts to leave, not when its fade ends.
  useLayoutEffect(() => {
    if (!present) restore.current();
  }, [present]);

  useEffect(() => {
    if (current < 0) return;
    document.getElementById(optionId(current))?.scrollIntoView?.({ block: "nearest" });
  }, [current]);

  function choose(item: PaletteItem) {
    onClose();
    item.run();
  }

  function onKey(e: ReactKeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!flat.length) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((current + step + flat.length) % flat.length);
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      const item = flat[current];
      if (item) choose(item);
    } else if (e.key === "Tab") {
      // The field is the dialog's one stop; options are reached with the arrows.
      e.preventDefault();
    }
  }

  let n = -1;
  const option = (item: PaletteItem) => {
    const i = ++n;
    return (
      <div
        key={item.id}
        id={optionId(i)}
        role="option"
        aria-selected={i === current}
        className={`cmdk-option${item.id === "build" ? " cmdk-build" : ""}`}
        onMouseMove={() => i !== current && setActive(i)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => choose(item)}
      >
        {i === current && <motion.span layoutId="cmd-active" className="cmdk-pill" aria-hidden="true" transition={moving ? SPRING_UI : { duration: 0 }} />}
        {item.icon && (
          <span className="cmdk-icon" aria-hidden="true">
            {item.icon}
          </span>
        )}
        <span className="cmdk-label">{item.id === "build" ? item.label : marked(item.label, q)}</span>
        {item.hint && <span className="cmdk-hint num">{item.hint}</span>}
      </div>
    );
  };

  // Arrives on a spring from just above; leaves in a quick fade. Without motion, `initial` is off and nothing moves.
  return (
    <div className="cmdk-layer" inert={!present}>
      <motion.div
        className="cmdk-scrim"
        aria-hidden="true"
        onMouseDown={onClose}
        initial={moving ? { opacity: 0 } : false}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0, transition: { duration: 0.14, ease: EASE_OUT } }}
        transition={{ duration: 0.18, ease: EASE_OUT }}
      />
      <motion.div
        ref={dialog}
        className="cmdk"
        role="dialog"
        aria-modal="true"
        aria-label="Command menu"
        onKeyDown={onKey}
        initial={moving ? { opacity: 0, scale: 0.96, y: -8 } : false}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.98, y: -4, transition: { duration: 0.12, ease: EASE_OUT } }}
        transition={{ ...SPRING_UI, opacity: { duration: 0.12, ease: EASE_OUT } }}
      >
        <div className="cmdk-field">
          <svg className="cmdk-glass" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16 16 4.5 4.5" />
          </svg>
          <input
            ref={input}
            role="combobox"
            aria-label="Search markets, pages or a belief"
            aria-expanded="true"
            aria-controls={`${ids}-list`}
            aria-autocomplete="list"
            aria-activedescendant={current >= 0 ? optionId(current) : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder="Search markets, pages, or type a belief…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
          />
          <kbd className="cmdk-esc" aria-hidden="true">
            esc
          </kbd>
          <button type="button" className="cmdk-close" onClick={onClose}>
            Close
          </button>
        </div>
        <motion.div layoutScroll id={`${ids}-list`} className="cmdk-list" role="listbox" aria-label="Results">
          {groups.map((g) => (
            <div key={g.name} role="group" aria-labelledby={`${ids}-g-${g.name.replace(/\W+/g, "")}`} className="cmdk-group">
              <div id={`${ids}-g-${g.name.replace(/\W+/g, "")}`} className="cmdk-group-name" role="presentation">
                {g.name}
              </div>
              {g.items.map(option)}
            </div>
          ))}
          {build && (
            <div role="group" aria-labelledby={`${ids}-g-build`} className="cmdk-group">
              <div id={`${ids}-g-build`} className="cmdk-group-name" role="presentation">
                Build from a belief
              </div>
              {option(build)}
            </div>
          )}
          {flat.length === 0 && <p className="cmdk-empty">Nothing matches “{query.trim()}”. Type a few more words to build from a belief.</p>}
        </motion.div>
        <div className="cmdk-foot">
          {note ? <span className="cmdk-note">{note}</span> : <span />}
          <span className="cmdk-keys" aria-hidden="true">
            <kbd>↑</kbd>
            <kbd>↓</kbd> move <kbd>↵</kbd> open
          </span>
        </div>
      </motion.div>
    </div>
  );
}
