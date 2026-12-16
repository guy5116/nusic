import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { jsonFile } from './session';

const Schema = z.object({ n: z.number().int() });
const dir = (): string => mkdtempSync(join(tmpdir(), 'nusic-session-'));

describe('jsonFile', () => {
  it('reads a missing, corrupt or invalid file as null', async () => {
    const d = dir();
    expect(await jsonFile(join(d, 'missing.json'), Schema).read()).toBeNull();
    writeFileSync(join(d, 'corrupt.json'), '{"n":');
    expect(await jsonFile(join(d, 'corrupt.json'), Schema).read()).toBeNull();
    writeFileSync(join(d, 'invalid.json'), '{"n":"x"}');
    expect(await jsonFile(join(d, 'invalid.json'), Schema).read()).toBeNull();
  });

  it('writes atomically into a new folder and reads it back', async () => {
    const path = join(dir(), 'nested', 'queue.json');
    const f = jsonFile(path, Schema);
    f.write({ n: 1 });
    expect(f.busy).toBe(true);
    await f.flushed();
    expect(f.busy).toBe(false);
    expect(await jsonFile(path, Schema).read()).toEqual({ n: 1 });
  });

  it('collapses writes that arrive while one is in flight into the latest', async () => {
    const path = join(dir(), 'deck.json');
    const f = jsonFile(path, Schema);
    for (let n = 1; n <= 50; n++) f.write({ n });
    await f.flushed();
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ n: 50 });
    f.write({ n: 51 }); // a write after the drain finished starts a new one
    await f.flushed();
    expect(await f.read()).toEqual({ n: 51 });
  });
});
