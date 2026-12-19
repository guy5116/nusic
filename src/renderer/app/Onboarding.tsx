// First-run onboarding (phase-7 §7.6, ADR-510–513): welcome → folders → download tools → privacy
// choices → theme → the download notice → ready. Each step reuses what owns it (Library folders,
// Download tools, the settings, the theme commands, the native notice), every answer is a setting
// or a command, and the step itself is the `onboarding.step` setting, so a quit resumes there.
// It covers the window like Stage view; the app below is inert meanwhile.
import { useEffect, useRef, type ReactNode } from 'react';
import { RadioButton, RadioField, RadioGroup } from 'react-aria-components';
import { TAGLINE } from '../../shared/constants';
import { t } from '../../shared/i18n';
import { ONBOARDING_STEPS, PRIVACY_CHOICES, type OnboardingStep } from '../../shared/onboarding';
import { settingById } from '../../shared/settings';
import { schemesOf } from '../../shared/theme/theme';
import { runCommand } from '../commands';
import { setSetting, useSetting } from '../stores/settings';
import { themeName, useThemes } from '../stores/themes';
import { useDesktopPalette, useUnthemed } from '../theme/engine';
import { MARK_URL } from '../ui/brand';
import { Button, Switch } from '../ui/controls';
import { FolderSetup } from '../views/LibraryFolders';
import { ToolSetup } from '../views/Tools';
import { Titlebar } from './Titlebar';
import styles from './Onboarding.module.css';

const go = (step: OnboardingStep | 'done'): void => {
  setSetting('onboarding.step', step);
};

/**
 * The download notice: main's native dialog, the one the first download would show, asked only
 * until it is accepted (ADR-513). Leaving setup before its step asks it too, so a first run never
 * ends without it.
 */
const notice = (): Promise<unknown> =>
  window.nusic.commands.dispatch({ id: 'downloads.notice', args: {}, origin: 'menu' });

export function Onboarding({ titlebar }: { titlebar: boolean }): React.JSX.Element {
  const saved = useSetting('onboarding.step');
  const step: OnboardingStep = saved === 'done' ? 'welcome' : saved;
  const at = ONBOARDING_STEPS.indexOf(step);
  // The privacy step is a consent screen (security.md §7): no theme or stylesheet applies while
  // it shows (ADR-545).
  useUnthemed(step === 'privacy');
  const heading = useRef<HTMLHeadingElement>(null);
  // Each step starts at its heading, so a screen reader reads where the user is.
  useEffect(() => {
    heading.current?.focus();
  }, [step]);
  // Closed, focus goes to the view's first control rather than nowhere.
  useEffect(
    () => () => {
      document
        .querySelector<HTMLElement>(
          '[data-ui="content"] :is(a[href], button, input, [tabindex="0"])',
        )
        ?.focus();
    },
    [],
  );
  const back = ONBOARDING_STEPS[at - 1];
  const next = ONBOARDING_STEPS[at + 1] ?? 'done';
  const skip = (): void => {
    if (at > ONBOARDING_STEPS.indexOf('legal')) go('done');
    else
      void notice().then(() => {
        go('done');
      });
  };
  return (
    <section
      className={styles.onboarding}
      data-ui="onboarding"
      data-state={step}
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        skip();
      }}
    >
      {titlebar && (
        <div className={styles.top}>
          <Titlebar />
        </div>
      )}
      <div className={styles.glow} aria-hidden />
      <div className={styles.card} data-ui="onboarding-card">
        <ol className={styles.steps} data-ui="onboarding-steps" aria-label={t('onboarding.steps')}>
          {ONBOARDING_STEPS.map((s, i) => (
            <li
              key={s}
              className={styles.dot}
              data-ui="onboarding-step-name"
              data-state={i < at ? 'done' : i === at ? 'current' : 'next'}
              aria-current={i === at ? 'step' : undefined}
            >
              <span className={styles.srOnly}>
                {t('onboarding.stepOf', { n: i + 1, total: ONBOARDING_STEPS.length })}
              </span>
              {t(`onboarding.step.${s}`)}
            </li>
          ))}
        </ol>
        <div className={styles.body} data-ui="onboarding-step">
          <h1 id="onboarding-title" ref={heading} tabIndex={-1} className={styles.title}>
            {t(`onboarding.${step}.title`)}
          </h1>
          <Step step={step} />
        </div>
        <footer className={styles.footer}>
          {back && (
            <Button
              data-ui="onboarding-back"
              onPress={() => {
                go(back);
              }}
            >
              {t('onboarding.back')}
            </Button>
          )}
          <span className={styles.spacer} />
          {step !== 'ready' && (
            <Button data-ui="onboarding-skip" onPress={skip}>
              {t('onboarding.skip')}
            </Button>
          )}
          <Button
            variant="primary"
            data-ui="onboarding-next"
            onPress={() => {
              if (step !== 'legal') {
                go(next);
                return;
              }
              void notice().then(() => {
                go(next);
              });
            }}
          >
            {t(`onboarding.${step}.next`)}
          </Button>
        </footer>
      </div>
    </section>
  );
}

function Step({ step }: { step: OnboardingStep }): ReactNode {
  switch (step) {
    case 'welcome':
      return (
        <>
          <img className={styles.mark} src={MARK_URL} alt="" />
          <p className={styles.tagline}>{TAGLINE}</p>
          <p className={styles.text}>{t('onboarding.welcome.body')}</p>
        </>
      );
    case 'folders':
      return (
        <>
          <p className={styles.text}>{t('onboarding.folders.body')}</p>
          <FolderSetup />
        </>
      );
    case 'tools':
      return (
        <>
          <p className={styles.text}>{t('onboarding.tools.body')}</p>
          <ToolSetup />
        </>
      );
    case 'privacy':
      return (
        <>
          <p className={styles.text}>{t('onboarding.privacy.body')}</p>
          <ul className={styles.choices}>
            {PRIVACY_CHOICES.map((id) => (
              <PrivacyChoice key={id} id={id} />
            ))}
          </ul>
        </>
      );
    case 'theme':
      return <ThemeStep />;
    case 'legal':
      return (
        <>
          <p className={styles.text}>{t('onboarding.legal.body')}</p>
          <h2 className={styles.subtitle}>{t('onboarding.legal.permitted')}</h2>
          <ul className={styles.permitted} data-ui="onboarding-permitted">
            {(['archive', 'bandcamp', 'soundcloud'] as const).map((s) => (
              <li key={s}>{t(`onboarding.legal.source.${s}`)}</li>
            ))}
          </ul>
        </>
      );
    case 'ready':
      return <p className={styles.text}>{t('onboarding.ready.body')}</p>;
  }
}

/** One service: its switch, off until the user turns it on, over what it sends and where. */
function PrivacyChoice({ id }: { id: (typeof PRIVACY_CHOICES)[number] }): React.JSX.Element {
  const on = useSetting(id);
  const def = settingById.get(id);
  const desc = `onboarding-${id.replace('.', '-')}`;
  return (
    <li className={styles.choice} data-ui="onboarding-choice" data-state={on ? 'on' : 'off'}>
      <Switch
        isSelected={on}
        aria-describedby={desc}
        onChange={(value) => {
          setSetting(id, value);
        }}
      >
        {t(def?.labelKey ?? id)}
      </Switch>
      <p id={desc} className={styles.desc}>
        {t(def?.descriptionKey ?? id)}
      </p>
    </li>
  );
}

/** Themes apply as they are chosen, so the step itself is the preview (phase-6 §6.1). */
function ThemeStep(): React.JSX.Element {
  const theme = useSetting('appearance.theme');
  const themes = useThemes((s) => s.all);
  const palette = useDesktopPalette((s) => s.name);
  return (
    <>
      <p className={styles.text}>{t('onboarding.theme.body')}</p>
      <RadioGroup
        value={theme}
        onChange={(id) => {
          runCommand('view.setTheme', { id });
        }}
        aria-label={t('onboarding.theme.themes')}
        className={styles.themes ?? ''}
        data-ui="onboarding-themes"
      >
        {[...themes].map(([id, file]) => {
          const schemes = schemesOf(id, themes);
          return (
            <RadioField key={id} value={id}>
              <RadioButton className={styles.theme ?? ''} data-ui="onboarding-theme">
                <span className={styles.themeName}>{themeName(id, file)}</span>
                <span className={styles.desc}>
                  {t(
                    `onboarding.theme.scheme.${schemes.length > 1 ? 'both' : (schemes[0] ?? 'dark')}`,
                  )}
                </span>
              </RadioButton>
            </RadioField>
          );
        })}
      </RadioGroup>
      <div className={styles.row}>
        <Button
          onPress={() => {
            runCommand('theme.desktopPalette', {});
          }}
        >
          {t('onboarding.theme.desktop')}
        </Button>
        {palette !== null && (
          <span className={styles.desc}>{t('onboarding.theme.synced', { name: palette })}</span>
        )}
      </div>
    </>
  );
}
