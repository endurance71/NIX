import type { ThemeColors } from '../theme/colors';

type RowPaletteColors = Pick<ThemeColors, 'tertiaryLabel' | 'destructive' | 'label' | 'accentText'>;

/**
 * Title and leading-icon colors of a settings row: dimmed when disabled, red when destructive,
 * otherwise the label color for the title and the custom (or accent) color for the icon.
 */
export function resolveNativeSettingsRowColors(
  {
    disabled,
    role,
    iconColor,
  }: { disabled: boolean; role: 'default' | 'destructive'; iconColor?: string },
  colors: RowPaletteColors,
): { foregroundColor: string; iconColor: string } {
  if (disabled) return { foregroundColor: colors.tertiaryLabel, iconColor: colors.tertiaryLabel };
  if (role === 'destructive') return { foregroundColor: colors.destructive, iconColor: colors.destructive };
  return { foregroundColor: colors.label, iconColor: iconColor ?? colors.accentText };
}
