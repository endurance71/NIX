import { describe, expect, it } from 'vitest';
import { resolveNativeSettingsRowColors } from './nativeSettingsRowColors';

const colors = {
  tertiaryLabel: 'tertiary',
  destructive: 'red',
  label: 'label',
  accentText: 'accent',
};

describe('resolveNativeSettingsRowColors', () => {
  it('uses the label and accent (or a custom icon color) by default', () => {
    expect(resolveNativeSettingsRowColors({ disabled: false, role: 'default' }, colors)).toEqual({
      foregroundColor: 'label',
      iconColor: 'accent',
    });
    expect(
      resolveNativeSettingsRowColors({ disabled: false, role: 'default', iconColor: 'green' }, colors),
    ).toEqual({ foregroundColor: 'label', iconColor: 'green' });
  });

  it('paints a destructive row red, ignoring the custom icon color', () => {
    expect(
      resolveNativeSettingsRowColors({ disabled: false, role: 'destructive', iconColor: 'green' }, colors),
    ).toEqual({ foregroundColor: 'red', iconColor: 'red' });
  });

  it('dims a disabled row, even when destructive', () => {
    expect(
      resolveNativeSettingsRowColors({ disabled: true, role: 'destructive', iconColor: 'green' }, colors),
    ).toEqual({ foregroundColor: 'tertiary', iconColor: 'tertiary' });
  });
});
