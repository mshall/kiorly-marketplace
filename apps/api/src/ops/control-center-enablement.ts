/**
 * Control Center programme enablement (founder 12 Dec 2026).
 *
 * The shell is ON by default in every environment (test / pilot / production).
 * Set CONTROL_CENTER_ENABLED=false only as an emergency kill switch.
 *
 * This does NOT turn on live Pay, AI, or other launch-locked catalogue flags —
 * those stay gated by their own evidence rules.
 */
export type ControlCenterEnv = 'local' | 'test' | 'staging' | 'pilot' | 'prod';

export function controlCenterEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env.CONTROL_CENTER_ENABLED ?? 'true').trim().toLowerCase();
  return v !== 'false' && v !== '0' && v !== 'off';
}

export function controlCenterEnablement(env: NodeJS.ProcessEnv = process.env): {
  enabled: boolean;
  defaultOn: boolean;
  environments: ControlCenterEnv[];
  killSwitch: 'CONTROL_CENTER_ENABLED=false';
  excludes: string[];
} {
  return {
    enabled: controlCenterEnabled(env),
    defaultOn: true,
    environments: ['local', 'test', 'staging', 'pilot', 'prod'],
    killSwitch: 'CONTROL_CENTER_ENABLED=false',
    excludes: ['live Pay / Gate D', 'AI catalogue flags', 'launch-locked money/messaging flags', 'kiorex.insurance_control_center'],
  };
}
