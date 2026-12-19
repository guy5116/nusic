// The LAN remote as the app shows it (phase-5 §5.5, security.md §6): whether it runs and where,
// the networks it can listen on, the paired devices and the party's requests. Tokens never
// appear here, except once in a pairing link.
import { z } from 'zod';

export const REMOTE_DEFAULT_PORT = 47_620;
export const AUTO_OFF_DEFAULT_HOURS = 8;
export const PARTY_LIMIT_DEFAULT = 6;

/** A dotted IPv4 address: the remote binds one interface's address, never a wildcard. */
export const Ipv4Schema = z
  .string()
  .max(15)
  .regex(/^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/);

export const RemoteRoleSchema = z.enum(['owner', 'guest']);

/** Remote IDs are a UUID's hex digits. */
export const RemoteIdSchema = z.string().regex(/^[0-9a-f]{32}$/);

export const RemoteStatusSchema = z.object({
  /** Null while off. `url` has no token. `until` is when it turns itself off (epoch ms). */
  running: z
    .object({ address: Ipv4Schema, port: z.number().int(), url: z.string(), until: z.number() })
    .nullable(),
  /** The machine's IPv4 interfaces, loopback last ("this computer only"). */
  interfaces: z.array(z.object({ name: z.string().max(100), address: Ipv4Schema })).max(64),
  devices: z
    .array(
      z.object({
        id: RemoteIdSchema,
        role: RemoteRoleSchema,
        /** "Phone 2", "Guest 3": numbered per role. */
        n: z.number().int().positive(),
        createdAt: z.number().int(),
        lastSeenAt: z.number().int().nullable(),
      }),
    )
    .max(200),
  /** Guests' requests waiting for the host, most votes first. */
  requests: z
    .array(
      z.object({
        id: z.number().int().positive(),
        trackId: z.number().int().positive(),
        title: z.string(),
        artist: z.string(),
        /** The guest who asked first. */
        guest: z.number().int().positive(),
        votes: z.number().int().positive(),
      }),
    )
    .max(500),
  /** Paired devices are kept in the secret store, unreadable this launch (ADR-582). */
  secretsUnreadable: z.boolean(),
});
export type RemoteStatus = z.output<typeof RemoteStatusSchema>;

/** A pairing link to show as a QR code, once. */
export const RemotePairingSchema = z.object({
  url: z.string().max(200),
  role: RemoteRoleSchema,
  n: z.number().int().positive(),
});
export type RemotePairing = z.output<typeof RemotePairingSchema>;
