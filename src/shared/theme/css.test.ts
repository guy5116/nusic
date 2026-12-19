// The stylesheet check (phase-6 §6.4, security.md §7): what a user or theme stylesheet may hold.
import { describe, expect, it } from 'vitest';
import { CSS_MAX_BYTES, cssProblem, themeCssProblem } from './css';

describe('cssProblem', () => {
  it('passes plain CSS, app images and inline data', () => {
    for (const ok of [
      '',
      '[data-ui="sidebar"] { background: oklch(0.2 0.02 300); scroll-behavior: smooth; }',
      '[data-ui="art"] { background-image: url(nusic-media://art/abc/256); }',
      '.x { background: URL( "data:image/png;base64,AAAA" ) }',
      "body { background: url('NUSIC-MEDIA://theme/dusk/background') }",
      '@media (min-width: 900px) { [data-ui="content"] { padding: 2rem } }',
      '[data-ui="app"]::before { content: "♪ ünïcode" }',
      '.transcript:hover, [data-ui="description"]:focus { color: var(--text-0) }',
    ])
      expect(cssProblem(ok), ok).toBeNull();
  });

  it('refuses @import, remote and file url(), URL strings, script and escapes', () => {
    for (const [css, problem] of [
      ['@import "https://evil.example/x.css";', 'import'],
      ['@IMPORT url(data:text/css,x);', 'import'],
      ['@\\69mport "x.css";', 'escape'],
      ['a { background: u\\72l(https://evil.example/t.png) }', 'escape'],
      ['a { background: url(https://evil.example/track.png) }', 'url'],
      ['a { background: url( "http://192.168.1.1/x" ) }', 'url'],
      ['a { background: url(file:///etc/passwd) }', 'url'],
      ['a { background: url(//evil.example/x) }', 'url'],
      ['a { background: url(/*c*/"data:x") }', 'url'],
      ['a { background: url(nusic-app://nusic/x.png) }', 'url'],
      ['a { background: url(data:x) url(https://e.example) }', 'url'],
      ['a { background: image-set("https://e.example/x.png" 1x) }', 'url'],
      ['a { background: -webkit-image-set("x.png" 1x) }', 'url'],
      ['a { background: image("https://e.example/x.png") }', 'url'],
      ['@font-face { font-family: x; src: src("https://e.example/f.woff2") }', 'url'],
      ['a { background: url(javascript:alert(1)) }', 'script'],
      ['a { content: "x"; b: vbscript:x }', 'script'],
      ['a { width: expression(alert(1)) }', 'script'],
      ['a { -moz-binding: url(x.xml#x) }', 'script'],
      ['a { behavior: url(x.htc) }', 'script'],
      [`a { content: "${'x'.repeat(CSS_MAX_BYTES)}" }`, 'size'],
      // Multi-byte text counts in bytes.
      [`a { content: "${'é'.repeat(CSS_MAX_BYTES / 2)}" }`, 'size'],
    ] as const)
      expect(cssProblem(css), css).toBe(problem);
  });
});

describe('themeCssProblem', () => {
  it('lets a pack restyle, with app images', () => {
    for (const ok of [
      '[data-ui="sidebar"] { opacity: 0.9; transition: opacity var(--dur-med) }',
      "body { background: url('nusic-media://theme/dusk/background') }",
      '[data-state="playing"] { --dur-spin: 4s }',
    ])
      expect(themeCssProblem(ok), ok).toBeNull();
  });

  it('refuses anything that moves, which your own stylesheet may do', () => {
    for (const css of [
      '@keyframes x { to { opacity: 0 } } a { animation: x 50ms infinite }',
      '@-webkit-keyframes x { to { opacity: 0 } }',
      // The app's own keyframes, by name.
      '[data-ui="app"] { animation-name: _pulse_1a2b3; animation-duration: 1ms }',
      'a { -webkit-animation: x 1s }',
      'a { ANIMATION-iteration-count: infinite }',
      'body { background: url(data:image/gif;base64,R0lGODlh) }',
      'body { background: URL( "data:image/svg+xml,<svg/>" ) }',
    ]) {
      expect(themeCssProblem(css), css).toBe('motion');
      expect(cssProblem(css), css).toBeNull();
    }
    // The user stylesheet's problems come first.
    expect(themeCssProblem('@import "x.css"; a { animation: x 1s }')).toBe('import');
  });
});
