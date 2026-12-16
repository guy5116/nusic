import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { sanitizeComponent } from '../../shared/sanitize';
import {
  DEFAULT_ALBUM_TEMPLATE,
  DEFAULT_SINGLES_TEMPLATE,
  parseTemplate,
  renderTemplate,
  type NamingValues,
} from '../../shared/naming';

const render = (template: string, v: NamingValues): { dirs: string[]; stem: string } => {
  const t = parseTemplate(template);
  if (!t) throw new Error(`invalid template ${template}`);
  return renderTemplate(t, v);
};

describe('naming templates', () => {
  it('renders the album default with zero-padded track numbers', () => {
    const v = { artist: 'A', albumartist: 'Band', album: 'Record', title: 'Song', track: 3 };
    expect(render(DEFAULT_ALBUM_TEMPLATE, v)).toEqual({
      dirs: ['Band', 'Record'],
      stem: '03 - Song',
    });
    // No album artist: the artist; no track number: the optional segment goes.
    expect(render(DEFAULT_ALBUM_TEMPLATE, { artist: 'A', album: 'R', title: 'S' })).toEqual({
      dirs: ['A', 'R'],
      stem: 'S',
    });
  });

  it('adds the disc prefix only on a multi-disc album', () => {
    const v = { artist: 'A', album: 'R', title: 'S', track: 7 };
    expect(render(DEFAULT_ALBUM_TEMPLATE, { ...v, disc: 1, discTotal: 1 }).stem).toBe('07 - S');
    expect(render(DEFAULT_ALBUM_TEMPLATE, { ...v, disc: 1 }).stem).toBe('07 - S');
    expect(render(DEFAULT_ALBUM_TEMPLATE, { ...v, disc: 1, discTotal: 2 }).stem).toBe('1-07 - S');
    expect(render(DEFAULT_ALBUM_TEMPLATE, { ...v, disc: 2 }).stem).toBe('2-07 - S');
  });

  it('renders the singles default', () => {
    expect(render(DEFAULT_SINGLES_TEMPLATE, { artist: 'A', title: 'S' })).toEqual({
      dirs: ['A', 'Singles'],
      stem: 'S',
    });
  });

  it('keeps a value with a slash inside its own component', () => {
    const r = render('{artist}/{title}.{ext}', { artist: 'AC/DC', title: '../x' });
    expect(r.dirs).toEqual(['AC/DC']);
    expect(sanitizeComponent(r.dirs[0] ?? '')).toBe('AC_DC');
    expect(sanitizeComponent(r.stem)).toBe('_._x');
  });

  it('drops an optional segment with any empty field, and falls back across fields', () => {
    const t = '{genre|year|artist}/[{year} - ]{album}.{ext}';
    expect(render(t, { artist: 'A', album: 'R' })).toEqual({ dirs: ['A'], stem: 'R' });
    expect(render(t, { artist: 'A', album: 'R', year: 1999 })).toEqual({
      dirs: ['1999'],
      stem: '1999 - R',
    });
  });

  it.each([
    '{title}',
    '{title}.mp3',
    '{nope}/{title}.{ext}',
    '{artist/{title}.{ext}',
    '{artist}}/{title}.{ext}',
    '[{artist}/{title}.{ext}',
    '[[{artist}]]/{title}.{ext}',
    '{artist}//{title}.{ext}',
    '{ext}/{title}.{ext}',
    '.{ext}',
  ])('refuses %s', (t) => {
    expect(parseTemplate(t)).toBeNull();
  });

  it('renders hostile values into components the sanitizer makes safe', () => {
    const t = parseTemplate(DEFAULT_ALBUM_TEMPLATE);
    if (!t) throw new Error('default template invalid');
    fc.assert(
      fc.property(fc.string(), fc.string(), fc.string(), (artist, album, title) => {
        const r = renderTemplate(t, { artist, album, title, track: 1 });
        return [...r.dirs, r.stem].every((c) => {
          const s = sanitizeComponent(c);
          return !/[/\\:*?"<>|]/u.test(s) && s !== '..' && s !== '.' && s !== '';
        });
      }),
    );
  });
});
