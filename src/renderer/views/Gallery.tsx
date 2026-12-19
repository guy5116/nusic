import { DotsThreeIcon, HeartIcon } from '@phosphor-icons/react';
import { useState } from 'react';
import { t } from '../../shared/i18n';
import {
  Button,
  Dialog,
  List,
  ListItem,
  MenuButton,
  MenuItem,
  Slider,
  Switch,
  ToggleButton,
} from '../ui/controls';
import styles from './Gallery.module.css';

/** Every styled control in every state, for screenshot review and theme authors (#/gallery). */
export function Gallery(): React.JSX.Element {
  const [volume, setVolume] = useState(60);
  const [dialog, setDialog] = useState(false);
  return (
    <div className={styles.page} data-ui="gallery">
      <h1 className={styles.title}>{t('gallery.title')}</h1>
      <section className={styles.row} aria-label={t('gallery.buttons')}>
        <Button variant="primary">{t('gallery.primary')}</Button>
        <Button>{t('gallery.quiet')}</Button>
        <Button variant="primary" isDisabled>
          {t('gallery.disabled')}
        </Button>
        <ToggleButton aria-label={t('gallery.buttons')} defaultSelected>
          <HeartIcon weight="fill" />
        </ToggleButton>
        <MenuButton
          label={t('gallery.menu')}
          icon={<DotsThreeIcon weight="bold" />}
          onAction={() => undefined}
        >
          <MenuItem id="a">{t('nav.import')}</MenuItem>
          <MenuItem id="b">{t('nav.diagnostics')}</MenuItem>
        </MenuButton>
        <Button
          onPress={() => {
            setDialog(true);
          }}
        >
          {t('gallery.openDialog')}
        </Button>
        <Switch defaultSelected>{t('tools.updates.auto')}</Switch>
        <Switch isDisabled>{t('tools.updates.nightly')}</Switch>
      </section>
      <section className={styles.sliders} aria-label={t('gallery.sliders')}>
        <Slider aria-label={t('player.volume')} value={volume} onChange={setVolume} />
        <Slider aria-label={t('player.position')} value={30} isDisabled />
      </section>
      <section className={styles.list} aria-label={t('gallery.list')}>
        <List aria-label={t('gallery.list')} selectionMode="single" defaultSelectedKeys={['warm']}>
          <ListItem id="warm">{t('gallery.items.warm')}</ListItem>
          <ListItem id="light">{t('gallery.items.light')}</ListItem>
          <ListItem id="contrast">{t('gallery.items.contrast')}</ListItem>
        </List>
      </section>
      <Dialog
        isOpen={dialog}
        onClose={() => {
          setDialog(false);
        }}
        title={t('gallery.dialog')}
        ui="gallery-dialog"
      >
        <p>{t('gallery.dialogBody')}</p>
        <Button
          variant="primary"
          slot="close"
          onPress={() => {
            setDialog(false);
          }}
        >
          {t('gallery.close')}
        </Button>
      </Dialog>
    </div>
  );
}

/** Fails to render, to show and test a view's error state (#/gallery/crash, ADR-592). */
export function CrashView(): React.JSX.Element {
  throw new Error('a view that fails to render, on purpose');
}
