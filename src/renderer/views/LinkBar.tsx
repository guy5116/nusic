// A playlist's link to its source (phase-3 §3.6): offered for a playlist imported from Spotify,
// YouTube Music, YouTube or SoundCloud; once on, when it was checked, the last change, and how it
// is kept in sync. Every control is a command; main re-checks while the app runs.
import { i18n, t } from '../../shared/i18n';
import type { LinkInfo } from '../../shared/linked';
import { runCommand } from '../commands';
import { useLibraryData } from '../stores/library';
import { usePlaylists } from '../stores/playlists';
import { Button, Select, Switch } from '../ui/controls';
import { formatDate } from '../ui/format';
import styles from './LinkBar.module.css';

const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });

const HOURS = ['6', '12', '24', '168'] as const;
/** A follow's length filters, in seconds (ADR-214). */
const LENGTHS = {
  songs: { minS: 60, maxS: 900 },
  short: { minS: 120, maxS: 480 },
  any: { minS: null, maxS: null },
} as const;
type Lengths = keyof typeof LENGTHS;
const lengthsOf = (l: LinkInfo): Lengths =>
  (Object.keys(LENGTHS) as Lengths[]).find(
    (k) => LENGTHS[k].minS === l.minS && LENGTHS[k].maxS === l.maxS,
  ) ?? 'songs';

export function LinkBar({ id }: { id: number }): React.JSX.Element | null {
  const version = usePlaylists((s) => s.version);
  const data = useLibraryData(`link:${String(id)}:${String(version)}`, () =>
    window.nusic.playlists.link({ id }),
  );
  const link = data?.link;
  if (!link) return null;
  const site = t(`playlist.link.sites.${link.site}`);
  const state = link.checking ? 'checking' : link.error ? 'error' : link.on ? 'on' : 'off';
  if (!link.on)
    return (
      <section className={styles.bar} data-ui="playlist-link" data-state={state}>
        <p className={styles.hint}>
          {t(link.follow ? 'playlist.link.followHint' : 'playlist.link.offerHint', { site })}
        </p>
        <Button
          onPress={() => {
            runCommand('playlist.link', { id });
          }}
        >
          {link.follow ? t('playlist.link.follow') : t('playlist.link.offer', { site })}
        </Button>
      </section>
    );
  const status = link.checking
    ? t('playlist.link.checking')
    : [
        link.checkedAt === null
          ? t('playlist.link.never')
          : t('playlist.link.checked', { when: formatDate(when, link.checkedAt) }),
        ...(link.nextAt === null
          ? []
          : [t('playlist.link.next', { when: formatDate(when, link.nextAt) })]),
      ].join(' · ');
  return (
    <section
      className={styles.bar}
      data-ui="playlist-link"
      data-state={state}
      aria-label={t('playlist.link.region')}
    >
      <div className={styles.text}>
        <strong>{t(link.follow ? 'playlist.link.following' : 'playlist.link.on', { site })}</strong>
        <span className={styles.status} role="status">
          {status}
        </span>
        {link.error && <span className={styles.error}>{t(link.error)}</span>}
        {link.last && !link.follow && (
          <span className={styles.status}>{t('playlist.link.last', { ...link.last })}</span>
        )}
      </div>
      <div className={styles.controls}>
        <Switch
          isSelected={link.auto}
          onChange={(auto) => {
            runCommand('playlist.linkOptions', { id, auto });
          }}
        >
          {t('playlist.link.auto')}
        </Switch>
        <Select
          label={t('playlist.link.every')}
          value={HOURS.find((h) => Number(h) === link.hours) ?? '24'}
          options={HOURS.map((h) => ({ value: h, label: t(`playlist.link.hours_${h}`) }))}
          onChange={(h) => {
            runCommand('playlist.linkOptions', { id, hours: Number(h) });
          }}
          ui="playlist-link-every"
        />
        {link.follow && (
          <Select
            label={t('playlist.link.lengths')}
            value={lengthsOf(link)}
            options={[
              { value: 'songs', label: t('playlist.link.lengthsSongs') },
              { value: 'short', label: t('playlist.link.lengthsShort') },
              { value: 'any', label: t('playlist.link.lengthsAny') },
            ]}
            onChange={(k) => {
              runCommand('playlist.linkOptions', { id, ...LENGTHS[k] });
            }}
            ui="playlist-link-lengths"
          />
        )}
        <Button
          isDisabled={link.checking}
          onPress={() => {
            runCommand('playlist.checkLink', { id });
          }}
        >
          {t('playlist.link.check')}
        </Button>
        <Button
          onPress={() => {
            runCommand('playlist.unlink', { id });
          }}
        >
          {t('playlist.link.unlink')}
        </Button>
      </div>
    </section>
  );
}
