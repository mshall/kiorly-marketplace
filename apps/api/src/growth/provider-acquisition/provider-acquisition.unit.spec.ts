import {
  PAC_ENABLE_ENV,
  canTransition,
  planCreate,
  planPatch,
  providerAcquisitionCrmDenial,
  providerAcquisitionCrmEnabled,
  registrationStateForStage,
} from './provider-acquisition';

describe('R10-17 provider acquisition CRM pure rules', () => {
  it('flag defaults OFF', () => {
    expect(providerAcquisitionCrmEnabled({})).toBe(false);
    expect(providerAcquisitionCrmDenial({})).toEqual(
      expect.objectContaining({ code: 'FEATURE_DISABLED', key: PAC_ENABLE_ENV, scope: 'env' }),
    );
    expect(providerAcquisitionCrmEnabled({ [PAC_ENABLE_ENV]: 'true' })).toBe(true);
  });

  it('unregistered prospect stages never imply verified provider', () => {
    expect(registrationStateForStage('PROSPECT', null)).toBe('UNREGISTERED');
    expect(registrationStateForStage('CONVERTED', 'org-1')).toBe('PENDING_VERIFICATION');
    expect(registrationStateForStage('ONBOARDING_HANDOFF', 'org-1')).toBe('PENDING_VERIFICATION');
  });

  it('allows the write lifecycle transitions and blocks illegal jumps', () => {
    expect(canTransition('PROSPECT', 'QUALIFYING')).toBe(true);
    expect(canTransition('QUALIFIED', 'DEMO_SCHEDULED')).toBe(true);
    expect(canTransition('OFFER', 'CONVERTING')).toBe(true);
    expect(canTransition('LOST', 'RE_ENGAGING')).toBe(true);
    expect(canTransition('PROSPECT', 'CONVERTED')).toBe(false);
    expect(canTransition('CONVERTED', 'PROSPECT')).toBe(false);
  });

  it('plans create with IMPORT → LEAD_IMPORTED (market from caller / market pack, not a literal)', () => {
    expect(planCreate({ displayName: 'Cairo Care Clinic', source: 'IMPORT' }).ok).toBe(false);
    const p = planCreate({ displayName: 'Cairo Care Clinic', source: 'IMPORT', market: 'ZY' });
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.row.stage).toBe('LEAD_IMPORTED');
    expect(p.row.market).toBe('ZY');
    expect(p.row.registrationState).toBe('UNREGISTERED');
  });

  it('requires linkedOrgRef and lostReason on conversion/loss', () => {
    const lost = planPatch(
      { stage: 'QUALIFIED', registrationState: 'UNREGISTERED', linkedOrgRef: null, revision: 1 },
      { stage: 'LOST', revision: 1 },
    );
    expect(lost.ok).toBe(false);

    const converted = planPatch(
      { stage: 'CONVERTING', registrationState: 'UNREGISTERED', linkedOrgRef: null, revision: 2 },
      { stage: 'CONVERTED', revision: 2 },
    );
    expect(converted.ok).toBe(false);

    const ok = planPatch(
      { stage: 'CONVERTING', registrationState: 'UNREGISTERED', linkedOrgRef: null, revision: 3 },
      { stage: 'CONVERTED', linkedOrgRef: 'clinic-eg-1', revision: 3 },
    );
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.patch.registrationState).toBe('PENDING_VERIFICATION');
  });
});
