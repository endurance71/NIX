import type { ReactElement, ReactNode } from 'react';
import { View } from 'react-native';
import { FieldGroup, ListItem, RNHostView, Text } from '@expo/ui';
import {
  Button as SwiftUIButton,
  HStack,
  Image as SwiftImage,
  Spacer,
  SwipeActions,
  Toggle,
  VStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityElement,
  accessibilityHidden,
  accessibilityHint,
  buttonStyle,
  disabled as swiftDisabled,
  font,
  foregroundStyle,
  frame,
  listRowBackground,
  listRowInsets,
  listRowSeparator,
  multilineTextAlignment,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import type { SFSymbol } from 'sf-symbols-typescript';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '../../hooks/useAppTheme';
import type { SettingsListState } from '../../lib/settingsListState';
import {
  isNativeSettingsToggleEnabled,
  resolveNativeSettingsRowKind,
} from '../../lib/nativeSettingsRow';
import { resolveNativeSettingsRowColors } from '../../lib/nativeSettingsRowColors';
import {
  APP_ICON_SIZE,
  resolveAppIconName,
  resolveSettingsIconMetrics,
  type AppIconName,
} from '../../theme/app-icons';
import { spacing } from '../../theme/spacing';
import { AvatarCircle } from './avatar-circle';

type NativeSettingsSectionProps = {
  title?: string;
  footer?: string;
  children: ReactNode;
};

export function NativeSettingsSection({ title, footer, children }: NativeSettingsSectionProps) {
  const { colors } = useAppTheme();

  return (
    <FieldGroup.Section title={title}>
      {children}
      {footer ? (
        <FieldGroup.SectionFooter>
          <Text
            modifiers={[
              font({ design: 'rounded', textStyle: 'footnote' }),
              foregroundStyle(colors.secondaryLabel),
            ]}>
            {footer}
          </Text>
        </FieldGroup.SectionFooter>
      ) : null}
    </FieldGroup.Section>
  );
}

type NativeSettingsRowProps = {
  title: string;
  supportingText?: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  onPress?: () => void;
  icon?: AppIconName;
  iconColor?: string;
  avatar?: {
    url?: string | null;
    storagePath?: string | null;
    emoji?: string | null;
    fallbackInitial?: string | null;
    size?: number;
  };
  role?: 'default' | 'destructive';
  disabled?: boolean;
  showsChevron?: boolean;
  switchValue?: boolean;
  onSwitchValueChange?: (value: boolean) => void;
  /** VoiceOver hint for a tappable row (what happens on activation). */
  accessibilityHint?: string;
  testID?: string;
};

function NativeSettingsLeading({
  avatar,
  icon,
  leading,
  color,
}: Pick<NativeSettingsRowProps, 'avatar' | 'icon' | 'leading'> & { color: string }) {
  const avatarSize = avatar?.size ?? 36;
  const iconMetrics = icon ? resolveSettingsIconMetrics(icon) : null;
  return avatar ? (
    <RNHostView matchContents>
      <View collapsable={false} style={{ width: avatarSize, height: avatarSize }}>
        <AvatarCircle
          size={avatarSize}
          url={avatar.url}
          storagePath={avatar.storagePath}
          emoji={avatar.emoji}
          fallbackInitial={avatar.fallbackInitial}
        />
      </View>
    </RNHostView>
  ) : icon ? (
    // A SwiftUI symbol, not a hosted React view: when the row re-renders (a title or disabled
    // change) SwiftUI rebuilds it, and a hosted React view could stay detached and vanish.
    <HStack spacing={0} alignment="center" modifiers={[frame({ width: 26, alignment: 'center' })]}>
      <SwiftImage
        systemName={resolveAppIconName(icon) as SFSymbol}
        size={iconMetrics?.size ?? APP_ICON_SIZE.settings}
        color={color}
        modifiers={[font({ size: iconMetrics?.size ?? APP_ICON_SIZE.settings, weight: iconMetrics?.weight ?? 'regular' })]}
      />
    </HStack>
  ) : (
    leading
  );
}

function NativeSettingsTrailing({
  trailing,
  showsChevron,
}: Pick<NativeSettingsRowProps, 'trailing' | 'showsChevron'>) {
  const { colors } = useAppTheme();
  // Always SwiftImage for disclosure — SymbolView inside / beside SwiftUI accessories
  // diverges in weight/tint from plain trailing chevrons.
  const chevron = showsChevron ? (
    <SwiftImage
      systemName={resolveAppIconName('chevronRight') as SFSymbol}
      size={APP_ICON_SIZE.xs}
      color={colors.tertiaryLabel}
    />
  ) : null;

  return trailing && chevron ? (
    <HStack alignment="center" spacing={spacing.sm}>
      {trailing}
      {chevron}
    </HStack>
  ) : (
    (trailing ?? chevron)
  );
}

/**
 * One settings row. Rows with `switchValue` are a labelled native `Toggle` (VoiceOver: "title,
 * switch, on"); rows with `onPress` are a row button; everything else is static content without a
 * button trait. A switch without `onSwitchValueChange` (e.g. offline) stays visible but disabled.
 */
export function NativeSettingsRow({
  title,
  supportingText,
  leading,
  trailing,
  onPress,
  icon,
  iconColor,
  avatar,
  role = 'default',
  disabled = false,
  showsChevron = false,
  switchValue,
  onSwitchValueChange,
  accessibilityHint: hint,
  testID,
}: NativeSettingsRowProps) {
  const { colors } = useAppTheme();
  const kind = resolveNativeSettingsRowKind({ switchValue, onPress });
  const { foregroundColor, iconColor: resolvedIconColor } = resolveNativeSettingsRowColors(
    { disabled, role, iconColor },
    colors,
  );
  const hasLeading = Boolean(avatar || icon || leading);
  const resolvedLeading = hasLeading ? (
    <NativeSettingsLeading
      avatar={avatar}
      icon={icon}
      leading={leading}
      color={resolvedIconColor}
    />
  ) : null;
  const titleText = (
    <Text modifiers={[font({ design: 'rounded', textStyle: 'body' }), foregroundStyle(foregroundColor)]}>{title}</Text>
  );
  const resolvedSupportingText = supportingText ? (
    <Text
      modifiers={[
        font({ design: 'rounded', textStyle: 'footnote' }),
        foregroundStyle(colors.secondaryLabel),
      ]}>
      {supportingText}
    </Text>
  ) : undefined;

  if (kind === 'toggle') {
    return (
      <NativeSettingsToggleRow
        leading={resolvedLeading}
        titleText={titleText}
        supportingText={resolvedSupportingText}
        disabled={disabled}
        switchValue={switchValue}
        onSwitchValueChange={onSwitchValueChange}
        testID={testID}
      />
    );
  }

  if (kind === 'static') {
    return (
      <NativeSettingsStaticRow
        leading={resolvedLeading}
        titleText={titleText}
        supportingText={resolvedSupportingText}
        trailing={trailing}
        showsChevron={showsChevron}
        testID={testID}
      />
    );
  }

  return (
    <NativeSettingsButtonRow
      leading={resolvedLeading}
      titleText={titleText}
      supportingText={resolvedSupportingText}
      trailing={trailing}
      showsChevron={showsChevron}
      onPress={onPress}
      disabled={disabled}
      hint={hint}
      testID={testID}
    />
  );
}

type NativeSettingsRowParts = {
  /** Already resolved leading (icon, avatar or custom view), `null` without one. */
  leading: ReactNode;
  titleText: ReactNode;
  supportingText: ReactNode;
  testID?: string;
};

function NativeSettingsToggleRow({
  leading,
  titleText,
  supportingText,
  disabled,
  switchValue,
  onSwitchValueChange,
  testID,
}: NativeSettingsRowParts &
  Pick<NativeSettingsRowProps, 'switchValue' | 'onSwitchValueChange'> & { disabled: boolean }) {
  const { colors } = useAppTheme();
  const enabled = isNativeSettingsToggleEnabled({ disabled, onSwitchValueChange });
  return (
    <HStack alignment="center" spacing={spacing.md} testID={testID}>
      {/* Leading is already SwiftUI (an avatar hosts its own RN view): no RNHostView here. */}
      {leading ? <HStack spacing={0} modifiers={[accessibilityHidden()]}>{leading}</HStack> : null}
      <Toggle
        isOn={switchValue}
        onIsOnChange={(value) => onSwitchValueChange?.(value)}
        modifiers={[tint(colors.accent), swiftDisabled(!enabled)]}
        testID={testID ? `${testID}-switch` : undefined}>
        {titleText}
        {supportingText}
      </Toggle>
    </HStack>
  );
}

function NativeSettingsStaticRow({
  leading,
  titleText,
  supportingText,
  trailing,
  showsChevron,
  testID,
}: NativeSettingsRowParts & Pick<NativeSettingsRowProps, 'trailing' | 'showsChevron'>) {
  const resolvedTrailing = <NativeSettingsTrailing trailing={trailing} showsChevron={showsChevron} />;
  return (
    <HStack
      alignment="center"
      spacing={spacing.md}
      testID={testID}
      modifiers={[accessibilityElement('combine')]}>
      {leading}
      <VStack alignment="leading" spacing={spacing.xxs}>
        {titleText}
        {supportingText}
      </VStack>
      <Spacer />
      {trailing || showsChevron ? resolvedTrailing : null}
    </HStack>
  );
}

function NativeSettingsButtonRow({
  leading,
  titleText,
  supportingText,
  trailing,
  showsChevron,
  onPress,
  disabled,
  hint,
  testID,
}: NativeSettingsRowParts &
  Pick<NativeSettingsRowProps, 'trailing' | 'showsChevron' | 'onPress'> & {
    disabled: boolean;
    hint?: string;
  }) {
  const resolvedTrailing = <NativeSettingsTrailing trailing={trailing} showsChevron={showsChevron} />;
  return (
    <ListItem
      leading={leading ?? undefined}
      trailing={resolvedTrailing}
      supportingText={supportingText}
      onPress={onPress}
      modifiers={[
        ...(disabled ? [swiftDisabled(true)] : []),
        ...(hint ? [accessibilityHint(hint)] : []),
      ]}
      testID={testID}>
      {titleText}
    </ListItem>
  );
}

export function NativeSettingsSwipeActions({
  children,
  actionLabel,
  onAction,
  destructive = true,
  allowsFullSwipe = false,
  disabled = false,
}: {
  children: ReactNode;
  actionLabel: string;
  onAction: () => void;
  destructive?: boolean;
  allowsFullSwipe?: boolean;
  disabled?: boolean;
}) {
  if (disabled) return <>{children}</>;

  return (
    <SwipeActions>
      {children}
      <SwipeActions.Actions edge="trailing" allowsFullSwipe={allowsFullSwipe}>
        <SwiftUIButton
          label={actionLabel}
          role={destructive ? 'destructive' : 'default'}
          onPress={onAction}
        />
      </SwipeActions.Actions>
    </SwipeActions>
  );
}

export function NativeSettingsActionRow({
  title,
  destructive,
  disabled,
  onPress,
  appearance = 'button',
}: {
  title: string;
  destructive?: boolean;
  disabled?: boolean;
  onPress: () => void;
  /**
   * `row`: a plain list-row button (red text when destructive), like "Sign Out of All Devices"
   * in iOS Settings — no capsule drawn inside the row.
   */
  appearance?: 'button' | 'row';
}) {
  return (
    <SwiftUIButton
      label={title}
      role={destructive ? 'destructive' : 'default'}
      onPress={onPress}
      modifiers={[
        ...(appearance === 'row'
          ? [buttonStyle('automatic')]
          : [buttonStyle(destructive ? 'bordered' : 'borderedProminent')]),
        swiftDisabled(Boolean(disabled)),
      ]}
    />
  );
}

/** What an empty list shows: the empty text, the offline note or a load error with Retry. */
export function NativeSettingsListStatus({
  state,
  emptyText,
  onRetry,
}: {
  state: SettingsListState;
  emptyText: string;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  if (state === 'items') return null;
  if (state === 'empty') return <NativeSettingsEmptyRow text={emptyText} />;
  if (state === 'offline') return <NativeSettingsEmptyRow text={t('root.offlineCacheMissing')} />;
  return (
    <>
      <NativeSettingsEmptyRow text={t('common.loadFailed')} />
      {onRetry ? <NativeSettingsRow title={t('common.retry')} icon="retry" onPress={onRetry} /> : null}
    </>
  );
}

/** Trailing count, like the unread count in Mail or pending updates in Settings. */
export function NativeSettingsCount({ count }: { count: number }) {
  const { colors } = useAppTheme();
  return (
    <Text modifiers={[font({ design: 'rounded', textStyle: 'body' }), foregroundStyle(colors.secondaryLabel)]}>
      {String(count)}
    </Text>
  );
}

export function NativeSettingsEmptyRow({ text }: { text: string }) {
  const { colors } = useAppTheme();
  return (
    <Text
      modifiers={[
        font({ design: 'rounded', textStyle: 'footnote' }),
        foregroundStyle(colors.secondaryLabel),
      ]}>
      {text}
    </Text>
  );
}

export function NativeSettingsCenteredFooter({
  lines,
  mark,
}: {
  lines: string[];
  /** A React view above the lines (e.g. a logo); give it a fixed size and `collapsable={false}`. */
  mark?: ReactElement;
}) {
  const { colors } = useAppTheme();
  return (
    <VStack
      alignment="center"
      spacing={spacing.xxs}
      modifiers={[
        listRowBackground('transparent'),
        listRowSeparator('hidden'),
        listRowInsets({ top: 10, leading: 0, bottom: 2, trailing: 0 }),
        frame({ maxWidth: Infinity, alignment: 'center' }),
      ]}>
      {mark ? <RNHostView matchContents>{mark}</RNHostView> : null}
      {lines.map((line) => (
        <Text
          key={line}
          modifiers={[
            font({ design: 'rounded', textStyle: 'footnote' }),
            foregroundStyle(colors.secondaryLabel),
            multilineTextAlignment('center'),
            frame({ maxWidth: Infinity, alignment: 'center' }),
          ]}>
          {line}
        </Text>
      ))}
    </VStack>
  );
}
