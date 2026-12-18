import { describe, expect, it } from 'vitest';
import { qrMatrix } from './qr';

// `qrencode -8 -l M -m 0` (libqrencode 4.1) for the same link, `#` dark: an independent encoder.
const QRENCODE = [
  '#######...###..##..#.####.#######',
  '#.....#...#.#..##.#..#..#.#.....#',
  '#.###.#.#.....###...##.#..#.###.#',
  '#.###.#.###.#.....#..##...#.###.#',
  '#.###.#.#..#..###...#.##..#.###.#',
  '#.....#.##..#....#.#.#....#.....#',
  '#######.#.#.#.#.#.#.#.#.#.#######',
  '........#.##..#.#..###.#.........',
  '#.#####..#..###.#####..#..#####..',
  '....#..##.#.##...#.#.#.#####.##..',
  '#####.#....#####.#...#....#.#.##.',
  '...#...#.#.#.#.#####.##.#.#.###..',
  '#.##.##.##..#.###..#..#.##.###.#.',
  '######..#....#.#..#...#......####',
  '.##.#.#.#.#.#.####....#.#....###.',
  '....##.##..###.#..####.#.#.####..',
  '.#....#####..#.####.#..#...##...#',
  '.#.###...#....#.#..#.#######.##.#',
  '####.##..#.#.####.#.#...#.#.#.##.',
  '#.##......#..##....#.#.#.##.#####',
  '#....##...##...#..#.######.#.#...',
  '#.#.##.#...#...##..#####..#..##.#',
  '#.#####.....#.#..##.##....##...#.',
  '#....#..#.#..#..#.#.###..#.######',
  '#..#.##...#.#....##.#..######.#..',
  '........##.###...#.#.#..#...#.#..',
  '#######..#..#.####.....##.#.#.##.',
  '#.....#.#.#.#...####.##.#...#.#.#',
  '#.###.#.#..#.#..#...#.#.######...',
  '#.###.#.##...###..#.#.#....######',
  '#.###.#.#.###..##.#...#.####.#...',
  '#.....#..##..###..#.##..#######..',
  '#######.###.####.##.#..##..##..#.',
];

const draw = (m: boolean[][]): string[] => m.map((r) => r.map((d) => (d ? '#' : '.')).join(''));

describe('qrMatrix', () => {
  it('matches libqrencode module for module on a pairing link', () => {
    expect(draw(qrMatrix('http://192.168.1.23:47620/#t=AbCdEfGhIjKlMnOpQrStUv'))).toEqual(QRENCODE);
  });

  it('picks the smallest version that holds the text', () => {
    expect(qrMatrix('a')).toHaveLength(21);
    // The longest pairing link: the widest IPv4 address and port.
    expect(qrMatrix('http://255.255.255.255:65535/#t=AbCdEfGhIjKlMnOpQrStUv')).toHaveLength(33);
    expect(qrMatrix('x'.repeat(106))).toHaveLength(41);
  });

  it('draws the finders and the dark module in every version', () => {
    for (const text of ['a', 'x'.repeat(40), 'x'.repeat(100)]) {
      const m = draw(qrMatrix(text));
      const s = m.length;
      for (const [x, y] of [
        [0, 0],
        [s - 7, 0],
        [0, s - 7],
      ] as const) {
        expect(m[y]?.slice(x, x + 7)).toBe('#######');
        expect(m[y + 2]?.slice(x, x + 7)).toBe('#.###.#');
      }
      expect(m[s - 8]?.[8]).toBe('#');
    }
  });

  it('refuses text past version 6', () => {
    expect(() => qrMatrix('x'.repeat(107))).toThrow();
  });
});
