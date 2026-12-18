// React Aria Components with token-based styles (phase-0 §0.4). Thin wrappers only: behavior,
// focus and keyboard handling come from React Aria; looks come from controls.module.css.
import { CaretDownIcon, CheckIcon } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import {
  Button as AriaButton,
  CheckboxButton,
  CheckboxField,
  Dialog as AriaDialog,
  Heading,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Menu,
  MenuItem as AriaMenuItem,
  MenuTrigger,
  Modal,
  ModalOverlay,
  Popover,
  ProgressBar as AriaProgressBar,
  RadioButton,
  RadioField,
  RadioGroup,
  Select as AriaSelect,
  SelectValue,
  Slider as AriaSlider,
  SliderThumb,
  SwitchButton,
  SwitchField,
  SliderTrack,
  SubmenuTrigger,
  Text,
  TextArea,
  TextField as AriaTextField,
  ToggleButton as AriaToggleButton,
  type ButtonProps,
  type CheckboxFieldProps,
  type Key,
  type ListBoxItemProps,
  type ListBoxProps,
  type MenuItemProps,
  type SliderProps,
  type SwitchFieldProps,
  type TextFieldProps,
  type ToggleButtonProps,
} from 'react-aria-components';
import styles from './controls.module.css';

/** Class names joined; a missing module class is a typo, so fail loudly in dev. */
function cls(...names: string[]): string {
  return names
    .map((n) => {
      const c = styles[n];
      if (c === undefined) throw new Error(`controls.module.css has no .${n}`);
      return c;
    })
    .join(' ');
}

type Variant = 'primary' | 'quiet' | 'icon';

export function Button({
  variant = 'quiet',
  ...props
}: Omit<ButtonProps, 'className'> & { variant?: Variant }): React.JSX.Element {
  return <AriaButton {...props} className={cls('button', variant)} />;
}

export function ToggleButton(props: Omit<ToggleButtonProps, 'className'>): React.JSX.Element {
  return <AriaToggleButton {...props} className={cls('button', 'icon')} />;
}

/** An on/off setting with its label. */
export function Switch({
  children,
  ...props
}: Omit<SwitchFieldProps, 'className' | 'children'> & { children: ReactNode }): React.JSX.Element {
  return (
    <SwitchField {...props}>
      <SwitchButton className={cls('switch')}>
        <span className={cls('switchTrack')} aria-hidden>
          <span className={cls('switchThumb')} />
        </span>
        {children}
      </SwitchButton>
    </SwitchField>
  );
}

/** A checkbox with its label. */
export function Checkbox({
  children,
  ...props
}: Omit<CheckboxFieldProps, 'className' | 'children'> & {
  children: ReactNode;
}): React.JSX.Element {
  return (
    <CheckboxField {...props}>
      <CheckboxButton className={cls('checkbox')}>
        <span className={cls('checkboxBox')} aria-hidden>
          <CheckIcon weight="bold" />
        </span>
        {children}
      </CheckboxButton>
    </CheckboxField>
  );
}

/** One option of many, in a list that drops down. */
export function Select<T extends string>({
  label,
  value,
  options,
  onChange,
  ui,
  labelHidden = false,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  ui?: string;
  /** The label is for screen readers only (a row whose columns say what each field is). */
  labelHidden?: boolean;
}): React.JSX.Element {
  return (
    <AriaSelect
      value={value}
      onChange={(k) => {
        const picked = options.find((o) => o.value === k);
        if (picked) onChange(picked.value);
      }}
      className={cls('field')}
      data-ui={ui}
    >
      <Label className={cls(labelHidden ? 'srOnly' : 'label')}>{label}</Label>
      <AriaButton className={cls('input', 'selectButton')}>
        <SelectValue className={cls('selectValue')} />
        <CaretDownIcon aria-hidden />
      </AriaButton>
      <Popover className={cls('popover')}>
        <ListBox className={cls('menu')}>
          {options.map((o) => (
            <ListBoxItem key={o.value} id={o.value} className={cls('menuItem')}>
              {o.label}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}

/** One of a few options side by side: a radio group drawn as segments. */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  description,
  ui,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  description?: string;
  ui?: string;
}): React.JSX.Element {
  return (
    <RadioGroup
      value={value}
      onChange={(v) => {
        const picked = options.find((o) => o.value === v);
        if (picked) onChange(picked.value);
      }}
      orientation="horizontal"
      className={cls('choice')}
      data-ui={ui}
    >
      <Label className={cls('label')}>{label}</Label>
      <div className={cls('segments')}>
        {options.map((o) => (
          <RadioField key={o.value} value={o.value}>
            <RadioButton className={cls('segment')}>{o.label}</RadioButton>
          </RadioField>
        ))}
      </div>
      {description && (
        <Text slot="description" className={cls('choiceHint')}>
          {description}
        </Text>
      )}
    </RadioGroup>
  );
}

export function Slider({
  origin,
  bare = false,
  ...props
}: Omit<SliderProps<number>, 'className' | 'children'> & {
  'aria-label': string;
  /** The value the fill starts from (an EQ band's 0 dB); the minimum by default. */
  origin?: number;
  /**
   * No line or fill, and a playhead for a thumb, over its container's height: something under it
   * draws the track (the seek bar's waveform, 7.3).
   */
  bare?: boolean;
}): React.JSX.Element {
  const vertical = props.orientation === 'vertical';
  return (
    <AriaSlider {...props} className={bare ? cls('slider', 'bare') : cls('slider')}>
      <SliderTrack className={cls('track')}>
        {({ state }) => {
          const at = state.getThumbPercent(0) * 100;
          const from = origin === undefined ? 0 : state.getValuePercent(origin) * 100;
          const start = `${String(Math.min(at, from))}%`;
          const size = `${String(Math.abs(at - from))}%`;
          return (
            <>
              <div
                className={cls('fill')}
                style={vertical ? { bottom: start, height: size } : { left: start, width: size }}
              />
              <SliderThumb className={cls('thumb')} />
            </>
          );
        }}
      </SliderTrack>
    </AriaSlider>
  );
}

/** Determinate when `value` is given, indeterminate otherwise. */
export function ProgressBar({
  value,
  max,
  label,
}: {
  value?: number;
  max?: number;
  label: string;
}): React.JSX.Element {
  return (
    <AriaProgressBar
      className={cls('progress')}
      aria-label={label}
      {...(value === undefined ? { isIndeterminate: true } : { value, maxValue: max ?? 100 })}
    >
      {({ percentage, isIndeterminate }) => (
        <div className={cls('progressTrack')}>
          <div
            className={cls(isIndeterminate ? 'progressSweep' : 'progressFill')}
            style={isIndeterminate ? undefined : { width: `${String(percentage ?? 0)}%` }}
          />
        </div>
      )}
    </AriaProgressBar>
  );
}

export function MenuButton({
  label,
  icon,
  onAction,
  children,
}: {
  label: string;
  icon: ReactNode;
  onAction: (key: Key) => void;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <MenuTrigger>
      <Button variant="icon" aria-label={label}>
        {icon}
      </Button>
      <Popover className={cls('popover')} placement="bottom start" offset={6}>
        <Menu className={cls('menu')} onAction={onAction}>
          {children}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

export function MenuItem(props: Omit<MenuItemProps, 'className'>): React.JSX.Element {
  return <AriaMenuItem {...props} className={cls('menuItem')} />;
}

/** A menu entry that opens a submenu of MenuItems; `selected` checks one of them. */
export function Submenu({
  label,
  selected,
  children,
}: {
  label: string;
  selected?: Key;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <SubmenuTrigger>
      <AriaMenuItem className={cls('menuItem', 'submenuItem')}>{label}</AriaMenuItem>
      <Popover className={cls('popover', 'submenu')} offset={-4}>
        <Menu
          aria-label={label}
          className={cls('menu')}
          {...(selected === undefined
            ? {}
            : { selectionMode: 'single' as const, selectedKeys: [selected] })}
        >
          {children}
        </Menu>
      </Popover>
    </SubmenuTrigger>
  );
}

export function Dialog({
  isOpen,
  onClose,
  title,
  ui,
  wide = false,
  children,
}: {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  /** data-ui name of the dialog, part of the theming API. */
  ui: string;
  /** A wider sheet whose body scrolls (the import sheet). */
  wide?: boolean;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      isDismissable
      className={cls('overlay')}
    >
      <Modal className={wide ? cls('modal', 'wide') : cls('modal')}>
        <AriaDialog className={wide ? cls('dialog', 'scrolls') : cls('dialog')} data-ui={ui}>
          <Heading slot="title" className={cls('dialogTitle')}>
            {title}
          </Heading>
          {children}
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}

export function List<T extends object>(
  props: Omit<ListBoxProps<T>, 'className'>,
): React.JSX.Element {
  return <ListBox {...props} className={cls('list')} />;
}

export function ListItem(props: Omit<ListBoxItemProps, 'className'>): React.JSX.Element {
  return <ListBoxItem {...props} className={cls('listItem')} />;
}

/** A labelled one-line text field. */
export function TextField({
  label,
  placeholder,
  labelHidden = false,
  list,
  ...props
}: Omit<TextFieldProps, 'className' | 'children'> & {
  label: string;
  placeholder?: string;
  /** The label is for screen readers only. */
  labelHidden?: boolean;
  /** The ID of a datalist of suggestions. */
  list?: string;
}): React.JSX.Element {
  return (
    <AriaTextField {...props} className={cls('field')}>
      <Label className={cls(labelHidden ? 'srOnly' : 'label')}>{label}</Label>
      <Input
        className={cls('input')}
        {...(placeholder === undefined ? {} : { placeholder })}
        {...(list === undefined ? {} : { list })}
      />
    </AriaTextField>
  );
}

/** A labelled text field of several lines. */
export function TextAreaField({
  label,
  placeholder,
  rows = 3,
  ...props
}: Omit<TextFieldProps, 'className' | 'children'> & {
  label: string;
  placeholder?: string;
  rows?: number;
}): React.JSX.Element {
  return (
    <AriaTextField {...props} className={cls('field')}>
      <Label className={cls('label')}>{label}</Label>
      <TextArea
        className={cls('input', 'textarea')}
        rows={rows}
        {...(placeholder === undefined ? {} : { placeholder })}
      />
    </AriaTextField>
  );
}
