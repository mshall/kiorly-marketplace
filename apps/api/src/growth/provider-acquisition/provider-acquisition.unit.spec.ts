import {
  PAC_ENABLE_ENV,
  canTransition,
  lifecyclePhaseOf,
  planCreate,
  planPatch,
  providerAcquisitionCrmDenial,
  providerAcquisitionCrmEnabled,
  rankDuplicateCandidates,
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

  it('R11-11 lifecycle covers registration → onboarding → activation and keeps conversion history stages', () => {
    expect(canTransition('CONVERTED', 'REGISTERING')).toBe(true);
    expect(canTransition('REGISTERING', 'REGISTERED')).toBe(true);
    expect(canTransition('REGISTERED', 'ONBOARDING')).toBe(true);
    expect(canTransition('ONBOARDING', 'ACTIVATED')).toBe(true);
    expect(canTransition('PROSPECT', 'ACTIVATED')).toBe(false);
    expect(lifecyclePhaseOf('QUALIFIED')).toBe('QUALIFICATION');
    expect(lifecyclePhaseOf('DEMO_SCHEDULED')).toBe('DEMO');
    expect(lifecyclePhaseOf('PROPOSAL')).toBe('PROPOSAL');
    expect(lifecyclePhaseOf('CONVERTED')).toBe('CONVERSION');
    expect(lifecyclePhaseOf('REGISTERED')).toBe('REGISTRATION');
    expect(lifecyclePhaseOf('ONBOARDING')).toBe('ONBOARDING');
    expect(lifecyclePhaseOf('ACTIVATED')).toBe('ACTIVATION');
    expect(registrationStateForStage('ACTIVATED', 'org-1')).toBe('PENDING_VERIFICATION');
  });

  it('R11-11 duplicate ranking returns reason codes and never implies a merge', () => {
    const ranked = rankDuplicateCandidates({
      displayName: 'Nile Care Clinic',
      linkedOrgRef: 'org-eg-1',
      rows: [
        { id: 'a', displayName: 'Nile Care Clinic', stage: 'QUALIFYING', registrationState: 'UNREGISTERED', linkedOrgRef: null },
        { id: 'b', displayName: 'Other Clinic', stage: 'CONVERTED', registrationState: 'PENDING_VERIFICATION', linkedOrgRef: 'org-eg-1' },
        { id: 'c', displayName: 'Unrelated', stage: 'PROSPECT', registrationState: 'UNREGISTERED', linkedOrgRef: null },
      ],
    });
    expect(ranked.map((r) => r.id).sort()).toEqual(['a', 'b']);
    expect(ranked.find((r) => r.id === 'a')?.reasonCodes).toContain('NAME_NORMALIZED_MATCH');
    expect(ranked.find((r) => r.id === 'b')?.reasonCodes).toContain('LINKED_ORG_MATCH');
    expect(ranked.every((r) => r.reasonCodes.length > 0)).toBe(true);
  });
});
