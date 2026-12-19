import { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from '../../shared/i18n';
import { Button } from './controls';
import styles from './ErrorBoundary.module.css';

interface Props {
  /** `app`: the whole window, recovered by a reload; `view`: one view, tried again in place. */
  scope: 'app' | 'view';
  /** A change (the route) clears a failure, so going elsewhere shows the new view. */
  resetOn?: unknown;
  children: ReactNode;
}

/**
 * Catches a render error below it (ADR-592). Without one React 19 unmounts the whole root, and
 * the window stays blank: the renderer is still alive, so main never reloads it.
 */
export class ErrorBoundary extends Component<Props, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidUpdate(prev: Props): void {
    if (this.state.failed && prev.resetOn !== this.props.resetOn) this.setState({ failed: false });
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(`[ui] the ${this.props.scope} failed to render`, error, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const { scope } = this.props;
    return (
      <section
        className={styles.crash}
        data-ui="crash"
        data-state={scope}
        role="alert"
        aria-labelledby="crash-title"
      >
        <h2 id="crash-title" className={styles.title}>
          {t(`crash.${scope}.title`)}
        </h2>
        <p className={styles.body}>{t(`crash.${scope}.body`)}</p>
        <Button
          variant="primary"
          onPress={() => {
            if (scope === 'app') location.reload();
            else this.setState({ failed: false });
          }}
        >
          {t(scope === 'app' ? 'crash.app.reload' : 'crash.view.retry')}
        </Button>
      </section>
    );
  }
}
