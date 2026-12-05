import { Fragment, type ReactNode } from "react";
import {
  HERO_CHECK_ROWS,
  HERO_RING_ROWS,
  HERO_STAMP_COLS,
  HERO_STAMP_RAMP,
  HERO_STAMP_ROWS,
  HERO_TICKET_ROWS,
} from "../images/hero-stamp-art.ts";

interface SpanRun {
  tone: string | null;
  text: string;
}

function rampLevel(ch: string): number {
  const idx = HERO_STAMP_RAMP.indexOf(ch);
  return idx > 0 ? idx : 0;
}

function buildRows(layers: readonly { rows: readonly string[]; prefix: "lp-g" | "lp-c" }[]): readonly (readonly SpanRun[])[] {
  const out: SpanRun[][] = [];
  for (let r = 0; r < HERO_STAMP_ROWS; r++) {
    const runs: SpanRun[] = [];
    for (let c = 0; c < HERO_STAMP_COLS; c++) {
      let ch = " ";
      let tone: string | null = null;
      for (const layer of layers) {
        const candidate = layer.rows[r]?.[c] ?? " ";
        const level = rampLevel(candidate);
        if (level > 0) {
          ch = candidate;
          tone = `${layer.prefix}-${level}`;
        }
      }
      const prev = runs[runs.length - 1];
      if (prev && prev.tone === tone) {
        prev.text += ch;
      } else {
        runs.push({ tone, text: ch });
      }
    }
    out.push(runs);
  }
  return out;
}

function buildSheenText(): string {
  const lines: string[] = [];
  for (let r = 0; r < HERO_STAMP_ROWS; r++) {
    let line = "";
    for (let c = 0; c < HERO_STAMP_COLS; c++) {
      const ch =
        (rampLevel(HERO_CHECK_ROWS[r]?.[c] ?? " ") >= 5 && HERO_CHECK_ROWS[r]?.[c]) ||
        (rampLevel(HERO_RING_ROWS[r]?.[c] ?? " ") >= 5 && HERO_RING_ROWS[r]?.[c]) ||
        (rampLevel(HERO_TICKET_ROWS[r]?.[c] ?? " ") >= 5 && HERO_TICKET_ROWS[r]?.[c]) ||
        " ";
      line += ch;
    }
    lines.push(line);
  }
  return lines.join("\n");
}

const TICKET_GRID = buildRows([{ rows: HERO_TICKET_ROWS, prefix: "lp-g" }]);
const STAMP_GRID = buildRows([
  { rows: HERO_RING_ROWS, prefix: "lp-g" },
  { rows: HERO_CHECK_ROWS, prefix: "lp-c" },
]);
const SHEEN_TEXT = buildSheenText();

function renderGrid(grid: readonly (readonly SpanRun[])[]): ReactNode {
  return grid.map((runs, r) => (
    <Fragment key={r}>
      {runs.map((run, i) =>
        run.tone ? (
          <span key={i} className={run.tone}>
            {run.text}
          </span>
        ) : (
          run.text
        ),
      )}
      {r < grid.length - 1 ? "\n" : null}
    </Fragment>
  ));
}

const TICKET_NODES = renderGrid(TICKET_GRID);
const STAMP_NODES = renderGrid(STAMP_GRID);

/**
 * Decorative 3D ASCII stamped-receipt artwork for the landing hero.
 * Hidden from assistive technology; renders statically on first paint with a single
 * loopless ~1s stamp-settle and specular verification sweep.
 */
export function HeroStampArt() {
  return (
    <div className="lp-hero-art" aria-hidden="true">
      <div className="lp-art-frame">
        <pre className="lp-art-layer lp-art-ticket">{TICKET_NODES}</pre>
        <pre className="lp-art-layer lp-art-stamp">{STAMP_NODES}</pre>
        <pre className="lp-art-layer lp-art-sheen">{SHEEN_TEXT}</pre>
      </div>
    </div>
  );
}
