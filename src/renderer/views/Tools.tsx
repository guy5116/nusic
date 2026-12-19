// Download tools (phase-2 §2.1): what each tool does, where it comes from, its license and size,
// and its install, health and updates. Installing asks again in a native dialog, which no theme
// can restyle (security.md §7). Diagnostics shows the same list without the explanations.
import { useCallback, useEffect, useState } from 'react';
import type { CommandArgs, CommandId } from '../../shared/commands';
import { t } from '../../shared/i18n';
import { TOOL_NAMES, toolSourceKey, type ToolsStatus } from '../../shared/tools';
import { setSetting, useSetting } from '../stores/settings';
import { Button, ProgressBar, Switch } from '../ui/controls';
import styles from './Tools.module.css';

type Tool = ToolsStatus['tools'][number];
type Run = <Id extends CommandId>(id: Id, args: CommandArgs<Id>) => void;

/** The status, kept current, and a way to run tool commands with their errors shown. */
function useTools(): { status: ToolsStatus | null; run: Run; error: string | null } {
  const [status, setStatus] = useState<ToolsStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    void window.nusic.tools.status({}).then((r) => {
      if (r.ok) setStatus(r.value);
    });
  }, []);
  useEffect(() => {
    refresh();
    const offTools = window.nusic.on('tools.changed', refresh);
    const offSettings = window.nusic.on('settings.changed', ({ id }) => {
      if (id.startsWith('tools.')) refresh();
    });
    return () => {
      offTools();
      offSettings();
    };
  }, [refresh]);
  const run: Run = (id, args) => {
    setError(null);
    void window.nusic.commands.dispatch({ id, args, origin: 'menu' }).then((r) => {
      if (!r.ok) setError(t(r.error.messageKey));
      refresh();
    });
  };
  return { status, run, error };
}

function stateOf(tool: Tool): string {
  if (tool.busy) return 'busy';
  const health = tool.managed?.health;
  if (health === 'tampered' || health === 'failed') return 'problem';
  return tool.binaries.every((b) => b.found) ? 'ready' : 'missing';
}

function ToolCard({
  tool,
  run,
  explain,
  distro,
}: {
  tool: Tool;
  run: Run;
  explain: boolean;
  distro: ToolsStatus['distro'];
}): React.JSX.Element {
  const channel = useSetting('tools.ytdlpChannel');
  const build = useSetting('tools.ffmpegBuild');
  const offline = useSetting('network.offline');
  const m = tool.managed;
  const args = { tool: tool.install };
  const busy = tool.busy !== null;
  const net = busy || offline; // main refuses these offline anyway
  const ready = tool.binaries.every((b) => b.found);
  return (
    <li
      className={styles.tool}
      data-ui="tool"
      data-state={stateOf(tool)}
      data-testid={`tool-${tool.install}`}
    >
      <div className={styles.text}>
        <h2 className={styles.name}>{TOOL_NAMES[tool.install]}</h2>
        {explain && <p className={styles.purpose}>{t(`tools.${tool.install}.purpose`)}</p>}
        <dl className={styles.facts}>
          {explain && (
            <>
              <dt>{t('tools.label.source')}</dt>
              <dd>{t(toolSourceKey(tool.install, channel, build, tool.installable))}</dd>
              <dt>{t('tools.label.license')}</dt>
              <dd>{t(`tools.${tool.install}.license`)}</dd>
              {tool.installable && (
                <>
                  <dt>{t('tools.label.size')}</dt>
                  <dd>{t('tools.size', tool.size)}</dd>
                </>
              )}
            </>
          )}
          {tool.binaries.map((b) => (
            <div key={b.binary} className={styles.binary} data-testid={`tool-binary-${b.binary}`}>
              <dt>{tool.binaries.length > 1 ? TOOL_NAMES[b.binary] : t('tools.label.location')}</dt>
              <dd className={b.found ? styles.path : undefined}>
                {b.found?.path ?? t('tools.missing')}
              </dd>
              {b.found && (
                <>
                  <dt>{t('tools.label.version')}</dt>
                  <dd className={styles.mono}>
                    {t('tools.versionFrom', {
                      version: b.found.version,
                      origin: t(`tools.origin.${b.found.origin}`),
                    })}
                  </dd>
                </>
              )}
            </div>
          ))}
          {m && (
            <>
              <dt>{t('tools.label.status')}</dt>
              <dd data-testid={`tool-health-${tool.install}`}>{t(`tools.health.${m.health}`)}</dd>
            </>
          )}
        </dl>
        {tool.binaries.flatMap((b) =>
          b.rejected.map((r) => (
            <p key={`${b.binary}${r.path}`} className={styles.hint}>
              {t('tools.rejected', { path: r.path, reason: t(`tools.reason.${r.reason}`) })}
            </p>
          )),
        )}
        {tool.busy && (
          <ProgressBar
            label={t(`tools.busy.${tool.busy.stage}`)}
            {...(tool.busy.stage === 'download' && tool.busy.total
              ? { value: tool.busy.received, max: tool.busy.total }
              : {})}
          />
        )}
        {!tool.installable && !ready && (
          <p className={styles.hint} data-testid="tool-system-hint">
            {distro ? t('tools.linuxFfmpeg') : t('tools.linuxFfmpegGeneric')}
            {distro && <code className={styles.command}>{t(`tools.distro.${distro}`)}</code>}
          </p>
        )}
        {explain &&
          tool.binaries.map((b) => (
            <div key={b.binary} className={styles.choose}>
              <Button
                isDisabled={busy}
                onPress={() => {
                  run('tools.choosePath', { binary: b.binary });
                }}
              >
                {tool.binaries.length > 1
                  ? t('tools.action.chooseFor', { name: TOOL_NAMES[b.binary] })
                  : t('tools.action.choose')}
              </Button>
              {b.configured !== null && (
                <Button
                  onPress={() => {
                    run('tools.clearPath', { binary: b.binary });
                  }}
                >
                  {t('tools.action.clear')}
                </Button>
              )}
            </div>
          ))}
      </div>
      <div className={styles.actions}>
        {tool.installable && !m && (
          <Button
            variant="primary"
            isDisabled={net}
            onPress={() => {
              run('tools.install', args);
            }}
          >
            {t('tools.action.install')}
          </Button>
        )}
        {m && tool.available && (
          <Button
            variant="primary"
            isDisabled={net}
            onPress={() => {
              run('tools.update', args);
            }}
          >
            {t('tools.action.update', { version: tool.available })}
          </Button>
        )}
        {m && (
          <Button
            isDisabled={busy}
            onPress={() => {
              run('tools.verify', args);
            }}
          >
            {t('tools.action.verify')}
          </Button>
        )}
        {m && tool.installable && (
          <Button
            isDisabled={net}
            onPress={() => {
              run('tools.reinstall', args);
            }}
          >
            {t('tools.action.reinstall')}
          </Button>
        )}
        {m?.previous && (
          <Button
            isDisabled={busy}
            onPress={() => {
              run('tools.rollback', args);
            }}
          >
            {t('tools.action.rollback', { version: m.previous })}
          </Button>
        )}
      </div>
    </li>
  );
}

/** The tool list. `explain` adds purpose, source, license, size and file choice (the Tools page). */
function ToolList({
  status,
  run,
  error,
  explain,
}: ReturnType<typeof useTools> & { explain: boolean }): React.JSX.Element | null {
  if (!status) return null;
  return (
    <>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <ul className={styles.tools}>
        {status.tools.map((tool) => (
          <ToolCard
            key={tool.install}
            tool={tool}
            run={run}
            explain={explain}
            distro={status.distro}
          />
        ))}
      </ul>
      <p className={styles.hint}>{t('tools.verification')}</p>
    </>
  );
}

/**
 * Onboarding's tools step (phase-7 §7.6): this page's cards, so consent and install are 2.1's own
 * flow, native dialog included (ADR-093).
 */
export function ToolSetup(): React.JSX.Element {
  return <ToolList {...useTools()} explain />;
}

/** Diagnostics' section: each tool's path, version, origin and health, with verify, reinstall and roll back. */
export function ToolDiagnostics(): React.JSX.Element {
  return <ToolList {...useTools()} explain={false} />;
}

export function Tools(): React.JSX.Element {
  const tools = useTools();
  const { status, run } = tools;
  const channel = useSetting('tools.ytdlpChannel');
  const auto = useSetting('tools.autoUpdate');
  const build = useSetting('tools.ffmpegBuild');
  const offline = useSetting('network.offline');
  const largest = status?.tools.find((x) => x.install === status.largest);
  const lastCheck = status?.lastCheck ?? null;
  const windows = status?.tools.some((x) => x.install === 'ffmpeg' && x.installable) ?? false;
  return (
    <div className={styles.page} data-ui="tools">
      <header className={styles.head}>
        <h1 className={styles.title}>{t('tools.title')}</h1>
        <p className={styles.body}>{t('tools.intro')}</p>
        {largest && (
          <p className={styles.body} data-testid="tools-largest">
            {t('tools.largest', { name: TOOL_NAMES[largest.install], size: largest.size.download })}
          </p>
        )}
        {offline && (
          <p className={styles.error} role="status">
            {t('error.net.offline')}
          </p>
        )}
      </header>
      <ToolList {...tools} explain />
      <section className={styles.updates} aria-labelledby="tools-updates">
        <h2 id="tools-updates" className={styles.heading}>
          {t('tools.updates.title')}
        </h2>
        <p className={styles.body}>{t('tools.updates.body')}</p>
        <div className={styles.switches}>
          <Switch
            isSelected={channel === 'nightly'}
            onChange={(on) => {
              setSetting('tools.ytdlpChannel', on ? 'nightly' : 'stable');
            }}
          >
            {t('tools.updates.nightly')}
          </Switch>
          <Switch
            isSelected={auto}
            onChange={(on) => {
              setSetting('tools.autoUpdate', on);
            }}
          >
            {t('tools.updates.auto')}
          </Switch>
          {windows && (
            <Switch
              isSelected={build === 'gyan'}
              onChange={(on) => {
                setSetting('tools.ffmpegBuild', on ? 'gyan' : 'yt-dlp');
              }}
            >
              {t('tools.updates.gyan')}
            </Switch>
          )}
        </div>
        <div className={styles.check}>
          <Button
            isDisabled={offline}
            onPress={() => {
              run('tools.checkUpdates', {});
            }}
          >
            {t('tools.action.checkUpdates')}
          </Button>
          <span className={styles.hint}>
            {lastCheck === null
              ? t('tools.updates.never')
              : t('tools.updates.lastCheck', {
                  date: new Date(lastCheck).toLocaleString(undefined, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }),
                })}
          </span>
        </div>
      </section>
    </div>
  );
}
