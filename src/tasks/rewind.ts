// Rewind's cards as PNGs (phase-7 §7.6, ADR-515), drawn here in the sandboxed tasks window from
// numbers and names only: no image is decoded, nothing is fetched. They take the app's own look,
// Nightshift's colors (read from tokens.css), the Fraunces display face and the app icon's glyph.
import displayFont from '@fontsource-variable/fraunces/files/fraunces-latin-opsz-normal.woff2?url';
import italicFont from '@fontsource-variable/fraunces/files/fraunces-latin-opsz-italic.woff2?url';
import uiFont from '@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2?url';
import icon from '../../resources/brand/nusic.svg?raw';
import tokensCss from '../renderer/theme/tokens.css?raw';
import { APP_NAME } from '../shared/constants';
import { t } from '../shared/i18n';
import { parseColor, toSrgb } from '../shared/theme/color';
import { cssTokens } from '../shared/theme/theme';
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  hoursOf,
  REWIND_CARDS,
  type Rewind,
  type RewindCard,
} from '../shared/rewind';
import type { TopRow } from '../shared/stats';

const NIGHTSHIFT = cssTokens(tokensCss);
/** A Nightshift token, read from tokens.css, as `#rrggbb` (a hex alpha may follow it). */
const hex = (token: string): string => {
  const c = parseColor(NIGHTSHIFT[token] ?? '', (n) => NIGHTSHIFT[n]);
  const rgb = c ? toSrgb(c) : [0, 0, 0];
  return `#${rgb
    .map((v) =>
      Math.round(Math.min(Math.max(v, 0), 1) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
};

/** Nightshift's colors, from its tokens, so the cards follow tokens.css. */
const INK = {
  page: hex('--surface-0'),
  raised: hex('--surface-1'),
  text: hex('--text-0'),
  muted: hex('--text-1'),
  accent: hex('--accent'),
  // The app icon's deeper amber (its gradient's lower stop in resources/brand/nusic.svg): no token.
  deep: '#e78b30',
};
const DISPLAY = "'Nusic Display', Georgia, serif";
const UI = "'Nusic UI', system-ui, sans-serif";
const PAD = 96;

let fonts: Promise<unknown> | null = null;
/** The bundled faces, once; a face that fails leaves the fallbacks in its place. */
function loadFonts(): Promise<unknown> {
  fonts ??= Promise.allSettled(
    [
      new FontFace('Nusic Display', `url(${displayFont})`, { weight: '100 900' }),
      new FontFace('Nusic Display', `url(${italicFont})`, { weight: '100 900', style: 'italic' }),
      new FontFace('Nusic UI', `url(${uiFont})`, { weight: '400 700' }),
    ].map(async (f) => {
      document.fonts.add(await f.load());
    }),
  );
  return fonts;
}

/** The glyph of the app icon (its `mark` group), as paths in the icon's 1024 units. */
const MARK = (() => {
  const group = /<g id="mark"[^>]*>([\s\S]*?)<\/g>/.exec(icon)?.[1] ?? '';
  const paths = [...group.matchAll(/<path d="([^"]+)"/g)].map((m) => new Path2D(m[1]));
  for (const c of group.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)) {
    const p = new Path2D();
    p.arc(Number(c[1]), Number(c[2]), Number(c[3]), 0, Math.PI * 2);
    paths.push(p);
  }
  return paths;
})();

type Ctx = OffscreenCanvasRenderingContext2D;

/** `text` cut with an ellipsis to fit `width` in the current font. */
function fit(ctx: Ctx, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > width) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

/** Writes `text` at the largest size up to `size` (down to `min`) that fits `width`. */
function headline(ctx: Ctx, text: string, y: number, size: number, min: number): void {
  let s = size;
  for (; s > min; s -= 8) {
    ctx.font = `400 ${String(s)}px ${DISPLAY}`;
    if (ctx.measureText(text).width <= CARD_WIDTH - PAD * 2) break;
  }
  ctx.fillText(fit(ctx, text, CARD_WIDTH - PAD * 2), PAD, y);
}

function frame(ctx: Ctx, card: RewindCard, year: number): void {
  const glow = (x: number, y: number, r: number, alpha: string): void => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `${INK.accent}${alpha}`);
    g.addColorStop(1, `${INK.accent}00`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  };
  ctx.fillStyle = INK.page;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  const i = REWIND_CARDS.indexOf(card);
  glow(i % 2 === 0 ? 220 : 860, 360 + i * 120, 900, '40');
  glow(i % 2 === 0 ? 900 : 180, 1700, 700, '1c');
  // The app icon's glyph and the year, top left.
  ctx.save();
  ctx.translate(PAD, PAD - 8);
  ctx.scale(72 / 560, 72 / 560);
  ctx.translate(-232, -224);
  ctx.fillStyle = INK.accent;
  for (const p of MARK) ctx.fill(p);
  ctx.restore();
  ctx.fillStyle = INK.text;
  ctx.font = `600 34px ${UI}`;
  ctx.letterSpacing = '6px';
  ctx.fillText(t('rewind.brand', { year }).toUpperCase(), PAD + 100, PAD + 46);
  ctx.letterSpacing = '0px';
  // The app's name, bottom left.
  ctx.fillStyle = INK.muted;
  ctx.font = `400 italic 44px ${DISPLAY}`;
  ctx.fillText(APP_NAME, PAD, CARD_HEIGHT - PAD);
}

function kicker(ctx: Ctx, text: string, y: number): void {
  ctx.fillStyle = INK.accent;
  ctx.font = `600 40px ${UI}`;
  ctx.letterSpacing = '4px';
  ctx.fillText(text.toUpperCase(), PAD, y);
  ctx.letterSpacing = '0px';
}

/** `text` in lines that fit `width`, at most `max`, the last one cut with an ellipsis. */
function wrap(ctx: Ctx, text: string, width: number, max: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  lines.push(line);
  const kept = lines.slice(0, max);
  if (lines.length > max) kept[max - 1] = fit(ctx, `${kept[max - 1] ?? ''}…`, width);
  return kept;
}

/** A big number with its line under it, wrapped; returns where the next part may start. */
function figure(ctx: Ctx, value: string, line: string, y: number): number {
  ctx.fillStyle = INK.text;
  headline(ctx, value, y, 300, 160);
  ctx.fillStyle = INK.accent;
  ctx.font = `400 italic 72px ${DISPLAY}`;
  const lines = wrap(ctx, line, CARD_WIDTH - PAD * 2, 2);
  lines.forEach((l, i) => {
    ctx.fillText(l, PAD, y + 100 + i * 80);
  });
  return y + 100 + lines.length * 80 + 90;
}

/** Ranked rows: a name and, under it, its plays (or its artists). */
function rows(ctx: Ctx, list: readonly TopRow[], y: number, from = 1): void {
  list.forEach((r, i) => {
    const top = y + i * 136;
    ctx.fillStyle = INK.deep;
    ctx.font = `400 60px ${DISPLAY}`;
    ctx.fillText(String(from + i), PAD, top);
    ctx.fillStyle = INK.text;
    ctx.font = `500 48px ${UI}`;
    ctx.fillText(fit(ctx, r.name || t('stats.untitled'), CARD_WIDTH - PAD * 2 - 90), PAD + 90, top);
    ctx.fillStyle = INK.muted;
    ctx.font = `400 34px ${UI}`;
    const sub = r.sub ?? t('stats.plays', { count: r.plays });
    ctx.fillText(fit(ctx, sub, CARD_WIDTH - PAD * 2 - 90), PAD + 90, top + 48);
  });
}

function none(ctx: Ctx, y: number): void {
  ctx.fillStyle = INK.muted;
  ctx.font = `400 italic 56px ${DISPLAY}`;
  ctx.fillText(t('rewind.none'), PAD, y);
}

/** Where a card's kicker sits; its number or name follows. Five rows end above the footer. */
const KICKER = 440;

function draw(ctx: Ctx, card: RewindCard, r: Rewind): void {
  frame(ctx, card, r.year);
  const hours = hoursOf(r.listenedMs);
  switch (card) {
    case 'hours': {
      kicker(ctx, t('rewind.card.hours'), KICKER + 160);
      const y = figure(
        ctx,
        t('rewind.number', { count: hours }),
        t('rewind.hoursLine', { count: hours }),
        KICKER + 460,
      );
      ctx.fillStyle = INK.text;
      ctx.font = `400 48px ${UI}`;
      ctx.fillText(t('rewind.playsLine', { count: r.plays }), PAD, y);
      return;
    }
    case 'artists': {
      kicker(ctx, t('rewind.card.artists'), KICKER);
      const [first, ...rest] = r.artists;
      if (!first) {
        none(ctx, KICKER + 160);
        return;
      }
      ctx.fillStyle = INK.text;
      headline(ctx, first.name, KICKER + 180, 150, 72);
      ctx.fillStyle = INK.accent;
      ctx.font = `400 italic 56px ${DISPLAY}`;
      ctx.fillText(t('stats.plays', { count: first.plays }), PAD, KICKER + 270);
      rows(ctx, rest, KICKER + 470, 2);
      return;
    }
    case 'discoveries':
    case 'night': {
      const night = card === 'night';
      kicker(ctx, t(`rewind.card.${card}`), KICKER);
      const count = night ? r.latePlays : r.newArtists;
      const y = figure(
        ctx,
        t('rewind.number', { count }),
        t(night ? 'rewind.lateLine' : 'rewind.newArtists', { count }),
        KICKER + 270,
      );
      const list = night ? r.lateNight : r.discoveries;
      if (list.length === 0) none(ctx, y);
      else rows(ctx, list, y);
      return;
    }
  }
}

/** Every card of `r` as a PNG, in REWIND_CARDS order. */
export async function rewindCards(r: Rewind): Promise<Uint8Array[]> {
  await loadFonts();
  const out: Uint8Array[] = [];
  for (const card of REWIND_CARDS) {
    const canvas = new OffscreenCanvas(CARD_WIDTH, CARD_HEIGHT);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2D context');
    ctx.textBaseline = 'alphabetic';
    draw(ctx, card, r);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    out.push(new Uint8Array(await blob.arrayBuffer()));
  }
  return out;
}
