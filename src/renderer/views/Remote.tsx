// The LAN remote (phase-5 §5.5, security.md §6): the Remote page, the bar shown on every view
// while it runs, and the pairing code. Turning it on and pairing ask natively first (main); this
// page only shows what main says and runs commands.
import { useEffect, useMemo, useState } from 'react';
import { BroadcastIcon } from '@phosphor-icons/react';
import { t } from '../../shared/i18n';
import { qrMatrix } from '../../shared/qr';
import type { RemotePairing, RemoteStatus } from '../../shared/remote';
import { runCommand } from '../commands';
import { useSetting } from '../stores/settings';
import { useUnthemed } from '../theme/engine';
import { Button, Dialog, Select } from '../ui/controls';
import styles from './Remote.module.css';

/** The remote's status, fetched again whenever main says it changed. */
function useRemote(): RemoteStatus | null {
  const [status, setStatus] = useState<RemoteStatus | null>(null);
  useEffect(() => {
    let live = true;
    const load = (): void => {
      void window.nusic.remote.status({}).then((r) => {
        if (live && r.ok) setStatus(r.value);
      });
    };
    load();
    const off = window.nusic.on('remote.changed', load);
    return () => {
      live = false;
      off();
    };
  }, []);
  return status;
}

const time = (ms: number): string =>
  new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const date = (ms: number): string => new Date(ms).toLocaleDateString();

/** On every view while the remote listens, with the way to stop it (security.md §6). */
export function RemoteBar(): React.JSX.Element | null {
  const status = useRemote();
  const on = status?.running;
  if (!on) return null;
  return (
    <div className={styles.bar} role="status" data-ui="remote-bar">
      <BroadcastIcon className={styles.icon} aria-hidden />
      <p className={styles.barText}>{t('remote.banner', { url: on.url, time: time(on.until) })}</p>
      <Button
        onPress={() => {
          runCommand('remote.disable', {});
        }}
      >
        {t('remote.turnOff')}
      </Button>
    </div>
  );
}

/** A QR code drawn as one path; black on white whatever the theme, so cameras read it. */
function QrCode({ text }: { text: string }): React.JSX.Element {
  const d = useMemo(() => {
    const m = qrMatrix(text);
    return {
      size: m.length + 8,
      path: m
        .flatMap((row, y) =>
          row.map((dark, x) => (dark ? `M${String(x + 4)} ${String(y + 4)}h1v1h-1z` : '')),
        )
        .join(''),
    };
  }, [text]);
  return (
    <svg
      className={styles.qr}
      viewBox={`0 0 ${String(d.size)} ${String(d.size)}`}
      role="img"
      aria-label={t('remote.pairing.qr')}
      data-ui="remote-qr"
      shapeRendering="crispEdges"
    >
      <path d={d.path} />
    </svg>
  );
}

/**
 * The pairing link main sent, once: shown as a code until closed, then forgotten. A security
 * prompt (security.md §7): no theme or stylesheet applies while it shows (ADR-545).
 */
export function RemotePairingDialog(): React.JSX.Element {
  const [pairing, setPairing] = useState<RemotePairing | null>(null);
  useEffect(() => window.nusic.on('remote.pairing', setPairing), []);
  useUnthemed(pairing !== null);
  return (
    <Dialog
      isOpen={pairing !== null}
      onClose={() => {
        setPairing(null);
      }}
      title={pairing ? t(`remote.pairing.${pairing.role}`, { n: pairing.n }) : ''}
      ui="remote-pairing"
    >
      {pairing && (
        <div className={styles.pairing}>
          <QrCode text={pairing.url} />
          <p className={styles.note}>{t('remote.pairing.note')}</p>
          <p className={styles.link} data-ui="remote-link">
            {pairing.url}
          </p>
          <Button
            variant="primary"
            onPress={() => {
              setPairing(null);
            }}
          >
            {t('remote.pairing.done')}
          </Button>
        </div>
      )}
    </Dialog>
  );
}

export function Remote(): React.JSX.Element {
  const status = useRemote();
  const address = useSetting('remote.address');
  const running = status?.running ?? null;
  const interfaces = status?.interfaces ?? [];
  const shown =
    address ?? interfaces.find((i) => i.address !== '127.0.0.1')?.address ?? interfaces[0]?.address;
  return (
    <div className={styles.view} data-ui="remote">
      <h1 className={styles.heading}>{t('remote.title')}</h1>
      <p className={styles.intro}>{t('remote.intro')}</p>

      <section
        className={styles.card}
        data-ui="remote-state"
        data-state={running ? 'on' : 'off'}
        aria-label={t('remote.title')}
      >
        <p className={styles.state}>
          {running
            ? t('remote.on', { url: running.url, time: time(running.until) })
            : t('remote.off')}
        </p>
        {!running && shown !== undefined && (
          <Select
            label={t('remote.network')}
            value={shown}
            options={interfaces.map((i) => ({
              value: i.address,
              label: `${i.address} (${i.address === '127.0.0.1' ? t('remote.thisComputer') : i.name})`,
            }))}
            onChange={(v) => {
              void window.nusic.settings.set({ id: 'remote.address', value: v });
            }}
            ui="remote-network"
          />
        )}
        <div className={styles.actions}>
          <Button
            variant={running ? 'quiet' : 'primary'}
            onPress={() => {
              runCommand(running ? 'remote.disable' : 'remote.enable', {});
            }}
          >
            {t(running ? 'remote.turnOff' : 'remote.turnOn')}
          </Button>
        </div>
      </section>

      <section className={styles.card} data-ui="remote-devices" aria-labelledby="remote-devices">
        <h2 id="remote-devices" className={styles.name}>
          {t('remote.devices')}
        </h2>
        <div className={styles.actions}>
          <Button
            onPress={() => {
              runCommand('remote.pair', { role: 'owner' });
            }}
          >
            {t('remote.pairPhone')}
          </Button>
          <Button
            onPress={() => {
              runCommand('remote.pair', { role: 'guest' });
            }}
          >
            {t('remote.inviteGuest')}
          </Button>
        </div>
        {status?.secretsUnreadable && (
          <p className={styles.warning} role="note" data-ui="secrets-unreadable">
            {t('error.secrets.unreadable')}
          </p>
        )}
        {status?.devices.length === 0 && <p className={styles.note}>{t('remote.noDevices')}</p>}
        <ul className={styles.list}>
          {status?.devices.map((d) => (
            <li key={d.id} className={styles.row} data-ui="remote-device" data-state={d.role}>
              <span className={styles.words}>
                <span>{t(`remote.${d.role}`, { n: d.n })}</span>
                <span className={styles.note}>
                  {t('remote.paired', { date: date(d.createdAt) })},{' '}
                  {d.lastSeenAt === null
                    ? t('remote.neverSeen')
                    : t('remote.lastSeen', { date: date(d.lastSeenAt) })}
                </span>
              </span>
              <Button
                onPress={() => {
                  runCommand('remote.revoke', { id: d.id });
                }}
              >
                {t('remote.remove')}
              </Button>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.card} data-ui="remote-requests" aria-labelledby="remote-requests">
        <h2 id="remote-requests" className={styles.name}>
          {t('remote.requests')}
        </h2>
        {status?.requests.length === 0 && <p className={styles.note}>{t('remote.noRequests')}</p>}
        <ul className={styles.list}>
          {status?.requests.map((r) => (
            <li key={r.id} className={styles.row} data-ui="remote-request">
              <span className={styles.words}>
                <span>
                  {r.title} · {r.artist}
                </span>
                <span className={styles.note}>
                  {t('remote.requestBy', {
                    guest: t('remote.guest', { n: r.guest }),
                    count: r.votes,
                  })}
                </span>
              </span>
              <Button
                variant="primary"
                onPress={() => {
                  runCommand('party.approve', { id: r.id });
                }}
              >
                {t('remote.approve')}
              </Button>
              <Button
                onPress={() => {
                  runCommand('party.decline', { id: r.id });
                }}
              >
                {t('remote.decline')}
              </Button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
