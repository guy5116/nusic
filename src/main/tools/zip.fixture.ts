// Builds zip archives for tests, including broken and hostile ones. Not shipped.
import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipSpec {
  name: string;
  data?: string | Uint8Array;
  /** Unix mode in the external attributes (type and permission bits). */
  mode?: number;
  store?: boolean;
  /** Overrides, for broken archives. */
  flags?: number;
  usize?: number;
  crc?: number;
  localName?: string;
}

export function makeZip(specs: ZipSpec[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const s of specs) {
    const data = Buffer.from(s.data ?? '');
    const body = s.store || data.length === 0 ? data : deflateRawSync(data);
    const method = s.store || data.length === 0 ? 0 : 8;
    const crc = s.crc ?? crc32(data);
    const usize = s.usize ?? data.length;
    const name = Buffer.from(s.name, 'latin1');
    const localName = Buffer.from(s.localName ?? s.name, 'latin1');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(s.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(usize, 22);
    local.writeUInt16LE(localName.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE((3 << 8) | 20, 4); // made on Unix
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(s.flags ?? 0, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(usize, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(((s.mode ?? 0o100644) << 16) >>> 0, 38);
    cen.writeUInt32LE(offset, 42);
    parts.push(local, localName, body);
    central.push(cen, name);
    offset += 30 + localName.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(specs.length, 8);
  end.writeUInt16LE(specs.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}
