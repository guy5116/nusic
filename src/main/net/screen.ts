// Import URL screening (security.md §4, threat 9; ADR-082). A URL the user wants to import must
// be http(s), carry no credentials, and point only at public addresses unless local sources are
// allowed. The result's `href` is the parsed, normalized URL: pass that to yt-dlp, never the raw
// string, so the tool sees exactly the host that was screened.
import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { err, ok, type Result } from '../../shared/result';
import { isStreaming, sourceOf, type Source } from './services';

export interface ScreenedUrl {
  href: string;
  host: string;
  source: Source;
}

export type AddressClass = 'public' | 'local' | 'never';

type Range = readonly [string, number];

/** Never a valid destination, whatever the settings: unspecified, multicast, reserved, broadcast. */
const NEVER_V4: Range[] = [
  ['0.0.0.0', 8],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
/** Refused unless local sources are allowed: loopback, RFC 1918, CGNAT, link-local. */
const LOCAL_V4: Range[] = [
  ['127.0.0.0', 8],
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['100.64.0.0', 10],
  ['169.254.0.0', 16],
];

/**
 * The same ranges as IPv6 forms that carry an IPv4 address in known bits: NAT64 (64:ff9b::/96),
 * IPv4-translated (::ffff:0:0/96) and 6to4 (2002::/16).
 */
function embedded(ranges: Range[]): { addr: string; prefix: number }[] {
  return ranges.flatMap(([v4, bits]) => {
    const [a = 0, b = 0, c = 0, d = 0] = v4.split('.').map(Number);
    const hi = ((a << 8) | b).toString(16);
    const lo = ((c << 8) | d).toString(16);
    return [
      { addr: `64:ff9b::${hi}:${lo}`, prefix: 96 + bits },
      { addr: `::ffff:0:${hi}:${lo}`, prefix: 96 + bits },
      { addr: `2002:${hi}:${lo}::`, prefix: 16 + bits },
    ];
  });
}

function blockList(v4: Range[], v6: Range[]): BlockList {
  const list = new BlockList();
  for (const [addr, bits] of v4) list.addSubnet(addr, bits, 'ipv4');
  for (const [addr, bits] of v6) list.addSubnet(addr, bits, 'ipv6');
  for (const { addr, prefix } of embedded(v4)) list.addSubnet(addr, prefix, 'ipv6');
  return list;
}

// BlockList also matches IPv4-mapped IPv6 (::ffff:a.b.c.d) against the IPv4 ranges.
const never = blockList(NEVER_V4, [
  ['::', 128],
  ['ff00::', 8],
]);
const local = blockList(LOCAL_V4, [
  ['::', 96], // ::1 and the deprecated IPv4-compatible form ::a.b.c.d
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // deprecated site-local
  ['64:ff9b:1::', 48], // local-use NAT64 (RFC 8215): only ever inside a local network
]);

export function classifyAddress(ip: string): AddressClass {
  const addr = ip.split('%')[0] ?? ''; // drop an IPv6 zone
  const family = isIP(addr);
  if (family === 0) return 'never';
  const type = family === 4 ? 'ipv4' : 'ipv6';
  if (never.check(addr, type)) return 'never';
  return local.check(addr, type) ? 'local' : 'public';
}

const refused = (allowLocal: boolean, cls: AddressClass): boolean =>
  cls === 'never' || (cls === 'local' && !allowLocal);

/** The synchronous part: scheme, credentials, literal addresses and the extractor. */
export function screenUrl(raw: string, allowLocal: boolean): Result<ScreenedUrl> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return err('IMPORT_URL_INVALID', 'error.importUrl.invalid');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    return err('IMPORT_URL_SCHEME', 'error.importUrl.scheme');
  if (url.username || url.password)
    return err('IMPORT_URL_CREDENTIALS', 'error.importUrl.credentials');
  // The URL parser already turned decimal, octal and hex IPv4 forms into dotted quads.
  const host = url.hostname;
  const literal = host.startsWith('[') ? host.slice(1, -1) : host;
  if (isIP(literal) !== 0 && refused(allowLocal, classifyAddress(literal)))
    return err('IMPORT_URL_LOCAL', 'error.importUrl.local');
  if (isStreaming(host)) return err('IMPORT_URL_STREAMING', 'error.importUrl.streaming');
  return ok({ href: url.href, host, source: sourceOf(host) });
}

export type Lookup = (host: string) => Promise<string[]>;

const systemLookup: Lookup = async (host) =>
  (await dnsLookup(host, { all: true, order: 'verbatim' })).map((a) => a.address);

export interface ScreenOptions {
  allowLocal: boolean;
  /** Resolving a name is network I/O, so offline mode refuses it. */
  offline: boolean;
  lookup?: Lookup;
  timeoutMs?: number;
}

/** getaddrinfo cannot be cancelled; past this, screening gives up and the lookup is abandoned. */
export const LOOKUP_TIMEOUT_MS = 5_000;

/** Screens a URL, resolving its host: every address it resolves to must pass. */
export async function screenImportUrl(
  raw: string,
  opts: ScreenOptions,
): Promise<Result<ScreenedUrl>> {
  const screened = screenUrl(raw, opts.allowLocal);
  if (!screened.ok) return screened;
  const host = screened.value.host;
  if (host.startsWith('[') || isIP(host) !== 0) return screened;
  if (opts.offline) return err('NET_OFFLINE', 'error.net.offline');
  let addresses: string[];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    addresses = await Promise.race([
      (opts.lookup ?? systemLookup)(host),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('timeout'));
        }, opts.timeoutMs ?? LOOKUP_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return err('IMPORT_URL_UNRESOLVED', 'error.importUrl.unresolved');
  } finally {
    clearTimeout(timer);
  }
  if (addresses.length === 0) return err('IMPORT_URL_UNRESOLVED', 'error.importUrl.unresolved');
  if (addresses.some((a) => refused(opts.allowLocal, classifyAddress(a))))
    return err('IMPORT_URL_LOCAL', 'error.importUrl.local');
  return screened;
}
