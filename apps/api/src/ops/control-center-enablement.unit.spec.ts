import { describe, expect, it } from '@jest/globals';
import { controlCenterEnabled, controlCenterEnablement } from './control-center-enablement';
import { isControlCenterKillSwitchPath } from './control-center-ao';

describe('controlCenterEnablement', () => {
  it('defaults ON for every env (kill switch is explicit false)', () => {
    expect(controlCenterEnabled({})).toBe(true);
    expect(controlCenterEnabled({ CONTROL_CENTER_ENABLED: 'true' })).toBe(true);
    expect(controlCenterEnabled({ CONTROL_CENTER_ENABLED: 'false' })).toBe(false);
    expect(controlCenterEnabled({ CONTROL_CENTER_ENABLED: '0' })).toBe(false);
    expect(isControlCenterKillSwitchPath('admin/internal/control-center/jit')).toBe(true);
    expect(isControlCenterKillSwitchPath('admin/internal/me')).toBe(false);
    const e = controlCenterEnablement({});
    expect(e.enabled).toBe(true);
    expect(e.defaultOn).toBe(true);
    expect(e.environments).toEqual(expect.arrayContaining(['test', 'pilot', 'prod']));
  });
});
