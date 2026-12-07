// The landing's scroll motion, as progressive enhancement: everything renders whole first, and only a browser that can
// animate (IntersectionObserver, and no reduced-motion preference) ever hides something to reveal it.
import { useEffect, useLayoutEffect, useState, type RefObject } from "react";

/** True where motion is wanted and the browser can tell when something scrolls into view. False in tests. */
export function canMove(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
    typeof IntersectionObserver !== "undefined"
  );
}

/**
 * "still" until there's a reason to move: no motion, or `el` already on screen when the page opened, so it never hides.
 * "wait" while `el` is below the fold (styles hold it back), then "go" once its top is 15% into the viewport.
 */
export type Reveal = "still" | "wait" | "go";

export function useReveal(el: RefObject<Element | null>): Reveal {
  const [state, setState] = useState<Reveal>("still");
  useLayoutEffect(() => {
    const node = el.current;
    if (!node || !canMove() || node.getBoundingClientRect().top < window.innerHeight * 0.85) return;
    setState("wait");
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setState("go");
        io.disconnect();
      },
      { rootMargin: "0px 0px -15% 0px" },
    );
    io.observe(node);
    return () => io.disconnect();
  }, [el]);
  return state;
}

/** True while any of `el` is on screen, for loops that should rest off it. Always false without motion. */
export function useOnScreen(el: RefObject<Element | null>): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const node = el.current;
    if (!node || !canMove()) return;
    const io = new IntersectionObserver(([entry]) => setOn(!!entry?.isIntersecting));
    io.observe(node);
    return () => io.disconnect();
  }, [el]);
  return on;
}
