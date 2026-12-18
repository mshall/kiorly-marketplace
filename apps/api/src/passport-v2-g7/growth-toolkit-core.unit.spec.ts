import { checkInvitationCopy, DEFAULT_MANUAL_BASELINE_SECONDS, JOIN_CODE, joinUrl, newJoinCode, printCheck, PRINT_SIZES, qrMatrix, redirectAllowed, renderPosterSvg, tenantMetrics, timeSaving, TRAINING, TRAINING_MODULES, LOCALES, type TenantFacts } from './growth-toolkit-core';

const facts = (o: Partial<TenantFacts> = {}): TenantFacts => ({ linkedPatients: 120, invitations: 200, activated: 90, counters: { ELIGIBLE_ARRIVAL: 50, SELF_CHECKIN: 20, REPEAT_BOOKING: 10, DIRECT_REPEAT_BOOKING: 4, INVOICE_ISSUED: 40, INVOICE_DELIVERED_DIGITAL: 30, FOLLOWUP_DUE: 8, FOLLOWUP_COMPLETED: 6, REGISTRATION_STARTED: 100, REGISTRATION_ABANDONED: 5, REGISTRATION_COMPLETED: 95 }, samples: { passportSeconds: [], manualSeconds: [], satisfaction: [] }, messagingCostMinor: 4000, profile: { filled: 6, required: 8 }, ...o });
const byId = (m: ReturnType<typeof tenantMetrics>) => Object.fromEntries(m.map((x) => [x.id, x]));

describe('s25 tenant metrics labels', () => {
  it('counts are MEASURED with formulas; missing denominators are UNAVAILABLE with a reason, never zero', () => {
    const m = byId(tenantMetrics(facts({ counters: {} })));
    expect(m.linked_patients).toMatchObject({ value: 120, label: 'MEASURED' });
    expect(m.self_check_in).toMatchObject({ value: null, label: 'UNAVAILABLE' }); expect(m.self_check_in!.reason).toMatch(/eligible arrivals/);
    const ok = byId(tenantMetrics(facts()));
    expect(ok.self_check_in).toMatchObject({ value: 40, label: 'MEASURED', formula: 'self check-ins / eligible arrivals' });
    expect(ok.profile_completeness!.value).toBe(75); expect(ok.communication_cost).toMatchObject({ value: 20, label: 'MEASURED' });
    expect(ok.invitation_activation!.value).toBe(45);
  });
  it('time saving is ESTIMATED with an explicit assumed baseline until both sample sets reach 30, then MEASURED', () => {
    const few = timeSaving(facts({ samples: { passportSeconds: [12, 14, 13], manualSeconds: [80], satisfaction: [] } }));
    expect(few.label).toBe('ESTIMATED'); expect(few.baseline).toMatch(/ASSUMED manual baseline 90s/); expect(few.value).toBe((DEFAULT_MANUAL_BASELINE_SECONDS - 13) * 95);
    const many = timeSaving(facts({ samples: { passportSeconds: Array(30).fill(15), manualSeconds: Array(30).fill(75), satisfaction: [] } }));
    expect(many).toMatchObject({ label: 'MEASURED', value: 60 * 95 }); expect(many.baseline).toMatch(/tenant median manual 75s/);
    expect(timeSaving(facts()).label).toBe('UNAVAILABLE');
  });
  it('satisfaction is withheld under ten responses', () => {
    expect(byId(tenantMetrics(facts({ samples: { passportSeconds: [], manualSeconds: [], satisfaction: [5, 4, 5] } }))).private_satisfaction).toMatchObject({ value: null, label: 'UNAVAILABLE' });
    expect(byId(tenantMetrics(facts({ samples: { passportSeconds: [], manualSeconds: [], satisfaction: Array(10).fill(4) } }))).private_satisfaction).toMatchObject({ value: 4, label: 'MEASURED' });
  });
});

describe('s25 QR, language, branch and print dimensions', () => {
  const url = joinUrl('https://test.kiorly.com/', 'abcdefghjk');
  it('join codes are unguessable looking, ambiguity-free and carry no identifiers', () => {
    const c = newJoinCode(); expect(c).toMatch(JOIN_CODE); expect(new Set(Array.from({ length: 200 }, newJoinCode)).size).toBe(200);
    expect(url).toBe('https://test.kiorly.com/p/join/abcdefghjk');
  });
  it('the QR matrix is valid and every print size keeps modules at or above 0.5mm', () => {
    const m = qrMatrix(url); expect(m.size).toBeGreaterThanOrEqual(21);
    for (const s of Object.keys(PRINT_SIZES) as (keyof typeof PRINT_SIZES)[]) { const c = printCheck(url, s); expect(c.ok).toBe(true); expect(c.moduleMm).toBeGreaterThanOrEqual(0.5); }
  });
  it('posters render per locale with physical dimensions, RTL for Arabic and the branch and org names', () => {
    for (const l of LOCALES) {
      const { svg } = renderPosterSvg({ orgDisplayName: 'Nile Clinic', branchName: 'Maadi', locale: l, size: 'A4', url });
      expect(svg).toContain('width="210mm"'); expect(svg).toContain('height="297mm"'); expect(svg).toContain(`lang="${l}"`); expect(svg).toContain('Nile Clinic'); expect(svg).toContain('Maadi'); expect(svg).toContain(l === 'ar' ? 'direction="rtl"' : 'direction="ltr"');
      expect(svg).toMatch(/Kiorly|كيورلي/);
    }
    expect(renderPosterSvg({ orgDisplayName: 'A', branchName: null, locale: 'en', size: 'CARD', url }).svg).toContain('width="85.6mm"');
  });
  it('escapes names and refuses an unscannable layout', () => {
    expect(renderPosterSvg({ orgDisplayName: '<script>x</script>', branchName: null, locale: 'en', size: 'A5', url }).svg).not.toContain('<script>');
    expect(() => renderPosterSvg({ orgDisplayName: 'A', branchName: null, locale: 'en', size: 'CARD', url: url + '/' + 'x'.repeat(300) })).toThrow(/UNSCANNABLE/);
  });
  it('redirects only to allow-listed https hosts', () => {
    expect(redirectAllowed('https://test.kiorly.com/signup', ['test.kiorly.com'])).toBe(true);
    expect(redirectAllowed('https://evil.example/x', ['test.kiorly.com'])).toBe(false); expect(redirectAllowed('http://test.kiorly.com/x', ['test.kiorly.com'])).toBe(false); expect(redirectAllowed('javascript:alert(1)', ['test.kiorly.com'])).toBe(false);
  });
});

describe('s25 training and no coercion', () => {
  it('every module has three steps in four languages', () => { for (const m of TRAINING_MODULES) for (const l of LOCALES) expect(TRAINING[m][l]).toHaveLength(3); });
  it('refuses copy that offers incentives or makes linking a condition of care', () => {
    for (const bad of ['Get a free check-up if you link', 'Linking is mandatory', 'احصل على خصم عند الربط', 'Obtenez une remise', 'Reciba un descuento']) expect(checkInvitationCopy(bad)).toMatchObject({ ok: false });
    expect(checkInvitationCopy('Link your records if you wish. You can still register at the desk.')).toEqual({ ok: true });
  });
});
