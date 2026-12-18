// What the command palette can run without asking (phase-5 §5.2, ADR-325, ADR-328).
import { z } from 'zod';
import type { CommandDef } from './commands';

/** Expansions of required enum fields past this many are not offered. */
const MAX_CHOICES = 64;

/**
 * The args the palette offers a command with: `{}` when it needs none, else one per choice of its
 * required enum (or literal) fields, such as one "Install a download tool" per tool. Null when it
 * needs anything else: a track, a playlist, a link.
 */
export function paletteArgs(def: CommandDef): Record<string, unknown>[] | null {
  if (def.args.safeParse({}).success) return [{}];
  if (!(def.args instanceof z.ZodObject)) return null;
  let out: Record<string, unknown>[] = [{}];
  for (const [k, f] of Object.entries(def.args.shape as Record<string, z.ZodType>)) {
    if (f instanceof z.ZodOptional || f instanceof z.ZodDefault) continue;
    const choices: unknown[] | null =
      f instanceof z.ZodEnum
        ? f.options
        : f instanceof z.ZodLiteral && f.values.size > 1
          ? [...f.values]
          : f instanceof z.ZodUnion && f.options.every((o) => o instanceof z.ZodLiteral)
            ? f.options.map((o) => o.value)
            : null;
    if (!choices) return null;
    out = out.flatMap((a) => choices.map((v) => ({ ...a, [k]: v })));
    if (out.length > MAX_CHOICES) return null;
  }
  return out.filter((a) => def.args.safeParse(a).success);
}

/**
 * Commands whose args the palette can't offer as such, and what runs each (ADR-328): a per-item
 * palette entry (`palette: …`, built in Palette.tsx with the command's ID), commands that run
 * it, or (`remote: <origin>`) only an origin outside the app, which must be allowed it. A command with no route here, no `paletteArgs` and no key binding with args is an orphan,
 * and `src/main/commands/registry.test.ts` fails on it.
 */
export const REACHED_BY: Readonly<Record<string, string>> = {
  'playback.playTrack': 'palette: a finished download',
  'queue.playContext': 'palette: songs found; Enter on a row',
  'queue.playNext': 'list.playNext',
  'queue.add': 'list.addToQueue',
  'queue.remove': 'list.remove',
  'queue.move': 'list.moveUp, list.moveDown',
  'playlist.rename': 'palette: the current playlist',
  'playlist.duplicate': 'palette: the current playlist',
  'playlist.delete': 'palette: the current playlist',
  'playlist.export': 'palette: the current playlist',
  'playlist.add': 'palette: the selection',
  'playlist.remove': 'list.remove',
  'playlist.move': 'list.moveUp, list.moveDown',
  'playlist.reorder': 'list.moveUp, list.moveDown',
  'downloads.start': 'import.openSheet',
  'downloads.cancel': 'palette: downloads',
  'downloads.retry': 'palette: downloads',
  'downloads.copyReport': 'palette: a failed download',
  'downloads.move': 'palette: a queued download (Move to top)',
  'nav.go': 'palette: views, albums, artists, playlists, settings',
  'library.removeFolder': 'palette: a library folder',
  'library.play': 'palette: songs found (Play the songs matching …)',
  'view.setTheme': 'palette: themes',
  'theme.save': 'theme.edit',
  'import.lookUp': 'import.openSheet',
  'import.pasteList': 'import.openSheet',
  'import.start': 'import.openSheet',
  'import.download': 'palette: Imports (Download matched songs on a session)',
  'find.search': 'find.open',
  'find.preview': 'find.open',
  'tags.apply': 'list.editTags, doctor.fix',
  'track.removeFromLibrary': 'list.removeFromLibrary',
  'track.deleteFile': 'list.deleteFile',
  'doctor.remove': 'doctor.fix',
  'doctor.trash': 'doctor.fix',
  'doctor.remux': 'doctor.fix',
  'doctor.setIgnored': 'doctor.ignore',
  'playlist.saveSmart': 'playlist.newSmart; palette: the current playlist',
  'output.select': 'palette: output devices',
  'eq.select': 'palette: EQ presets',
  'eq.edit': 'palette: the EQ mode (graphic or parametric)',
  'eq.delete': 'palette: EQ presets of the user',
  'eq.import': 'eq.chooseFile',
  'matches.accept': 'review.accept',
  'matches.skip': 'review.skip',
  'matches.acceptAbove': 'review.acceptAbove',
  'matches.skipNotFound': 'review.skipNotFound',
  'matches.search': 'review.searchAgain',
  'matches.preview': 'review.preview',
  'lyrics.save': 'lyrics.edit',
  'watch.removeFolder': 'palette: a watch folder',
  'watch.setAuto': 'palette: a watch folder (Import new songs at once / Offer new songs)',
  'manifest.rebuild': 'manifest.open',
  'spotify.read': 'spotify.connect',
  'import.deezer': 'import.fromSource',
  'import.listenbrainz': 'import.fromSource',
  'history.remove': 'history.show',
  'view.moveSidebarItem': 'list.moveUp, list.moveDown',
  'playlist.pin': 'palette: the current playlist',
  'playlist.unpin': 'palette: the current playlist',
  'profile.switch': 'palette: profiles',
  'profile.create': 'profile.new',
  'playlist.link': 'palette: the current playlist',
  'playlist.unlink': 'palette: the current playlist',
  'playlist.checkLink': 'palette: the current playlist',
  'playlist.linkOptions': 'palette: the current playlist (Download new songs by themselves)',
  'import.follow': 'import.openSheet',
  'remote.revoke': 'palette: a paired device',
  'party.approve': 'palette: a guest’s request',
  'party.decline': 'palette: a guest’s request',
  // Run only from outside the app: the LAN remote's guest page (ADR-353).
  'party.request': 'remote: guest',
};
