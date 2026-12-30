/**
 * Q-706 consumer adapter: `patient-identity.consentChanges` (BC 0.101.0, additive owner change-feed read) — bounded, watermark-paged,
 * fail-closed. Synthetic data only; no DB, network, flag value, TEST or LIVE. Red-first: every contract below is asserted before
 * the adapter exists; the adapter must never throw, never return a partial page and never widen a failure into an empty feed.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Test } from '@nestjs/testing';
import { describe, expect, it, jest } from '@jest/globals';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import {
  CONSENT_CHANGES_DEFAULT_LIMIT,
  CONSENT_CHANGES_MAX_LIMIT,
  CONSENT_CHANGES_PORT,
  type ConsentChangeRow,
  type ConsentChangesAnswer,
  type ConsentChangesCursor,
} from '@kiorly/platform/patient/patient-public';
import { PortClients } from '@kiorly/platform/service-ports/service-ports-public';
import {
  CONSENT_CHANGES_READ_PORT,
  CONSENT_CHANGES_TIMEOUT_MS,
  ConsentChangesModule,
  ConsentChangesReader,
  consumeConsentChangesPage,
  type ConsentChangesPageResult,
} from './consent-changes';

const SUB = 'sub-q706-consumer';
const PURPOSE = 'ANALYTICS_MEASUREMENT';
const iso = (min: number, sec = 0): string => new Date(Date.UTC(2027, 2, 10, 10, min, sec)).toISOString();
const row = (id: string, at: string, over: Partial<ConsentChangeRow> = {}): ConsentChangeRow => ({ id, sub: SUB, purpose: PURPOSE, granted: true, version: 'v1', at, ...over });
const lastCursor = (items: ConsentChangeRow[]): ConsentChangesCursor | null => {
  const last = items[items.length - 1];
  return last ? { createdAt: last.at, id: last.id } : null;
};
const answer = (items: ConsentChangeRow[], hasMore = false, nextCursor: ConsentChangesCursor | null = lastCursor(items)): ConsentChangesAnswer => ({ items, hasMore, nextCursor });

function portOf(impl: (input: unknown) => Promise<unknown>) {
  const consentChanges = jest.fn(impl);
  return { consentChanges, port: { consentChanges } };
}

/** A valid single page: two rows, same createdAt, id order breaks the tie (r1 then r2; r3 strictly later). */
const R1 = row('r1', iso(0));
const R2 = row('r2', iso(5));
const R3 = row('r3', iso(5)); // same createdAt as R2, id after R2 -> the next page must include it
const R4 = row('r4', iso(6));

describe('Q-706 consumer contract constants: re-exported from BC 0.101.0, never forked', () => {
  it('pins the owner op registration (patient-identity.consentChanges, read-only, 3000 ms) and the BC page bounds', () => {
    expect(CONSENT_CHANGES_PORT).toEqual({ port: 'patient-identity', op: 'consentChanges', mutating: false, timeoutMs: 3000 });
    expect(CONSENT_CHANGES_TIMEOUT_MS).toBe(CONSENT_CHANGES_PORT.timeoutMs);
    expect(CONSENT_CHANGES_MAX_LIMIT).toBe(200);
    expect(CONSENT_CHANGES_DEFAULT_LIMIT).toBe(100);
  });
});

describe('Q-706 bounded watermark paging: (createdAt, id) tie-break, no duplicate, no skip', () => {
  it('sends the closed normalised input ({ limit } only when no cursor) and returns the owner page', async () => {
    const { port, consentChanges } = portOf(async () => answer([R1, R2], true));
    const got = await consumeConsentChangesPage(port, { limit: 2 });
    expect(got).toEqual({ ok: true, items: [R1, R2], nextCursor: { createdAt: R2.at, id: R2.id }, hasMore: true });
    expect(consentChanges).toHaveBeenCalledTimes(1);
    expect(consentChanges.mock.calls[0]![0]).toEqual({ limit: 2 }); // no cursor key at all on the first page
  });

  it('defaults the limit to BC CONSENT_CHANGES_DEFAULT_LIMIT (100) and never invents a filter/window', async () => {
    const { port, consentChanges } = portOf(async () => answer([R1], false));
    const got = await consumeConsentChangesPage(port, {});
    expect(got.ok).toBe(true);
    expect(consentChanges.mock.calls[0]![0]).toEqual({ limit: 100 });
  });

  it('replays the cursor as { createdAt, id }: next page starts strictly AFTER the last row, so an equal-createdAt higher id is not skipped', async () => {
    const { port, consentChanges } = portOf(async (input: unknown) => {
      const i = input as { cursor?: ConsentChangesCursor };
      return i.cursor ? answer([R3, R4], false) : answer([R1, R2], true);
    });
    const p1 = await consumeConsentChangesPage(port, { limit: 2 });
    expect(p1).toEqual({ ok: true, items: [R1, R2], nextCursor: { createdAt: R2.at, id: R2.id }, hasMore: true });
    const p2 = await consumeConsentChangesPage(port, { cursor: p1.ok ? p1.nextCursor : null, limit: 2 });
    expect(p2).toEqual({ ok: true, items: [R3, R4], nextCursor: { createdAt: R4.at, id: R4.id }, hasMore: false });
    expect(consentChanges.mock.calls[1]![0]).toEqual({ limit: 2, cursor: { createdAt: R2.at, id: R2.id } });
    const seen = [...(p1.ok ? p1.items : []), ...(p2.ok ? p2.items : [])].map((r) => r.id);
    expect(seen).toEqual(['r1', 'r2', 'r3', 'r4']); // no duplicate and no skip across the tie boundary
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('accepts a limit of 1 and 200 at the bounds, and an empty final page as a valid (not failed) answer', async () => {
    for (const limit of [1, 200]) {
      const { port, consentChanges } = portOf(async () => answer([], false, null));
      const got = await consumeConsentChangesPage(port, { limit });
      expect(got).toEqual({ ok: true, items: [], nextCursor: null, hasMore: false });
      expect(consentChanges.mock.calls[0]![0]).toEqual({ limit });
    }
  });
});

describe('Q-706 closed input: only cursor and limit; bounded; no caller filter, sub or open window', () => {
  const bad: Array<[string, unknown]> = [
    ['null', null],
    ['array', []],
    ['string', 'limit=1'],
    ['number', 5],
    ['caller filter (where)', { where: { sub: SUB } }],
    ['caller subject', { sub: SUB }],
    ['open since window', { since: iso(0) }],
    ['limit 0', { limit: 0 }],
    ['limit 201', { limit: 201 }],
    ['limit 1.5', { limit: 1.5 }],
    ['limit string', { limit: '10' }],
    ['limit null', { limit: null }],
    ['cursor non-canonical ISO (no millis)', { cursor: { createdAt: '2027-03-10T10:00:00Z', id: 'r1' } }],
    ['cursor empty id', { cursor: { createdAt: iso(0), id: '' } }],
    ['cursor id with whitespace', { cursor: { createdAt: iso(0), id: 'a b' } }],
    ['cursor id too long', { cursor: { createdAt: iso(0), id: 'x'.repeat(129) } }],
    ['cursor missing id', { cursor: { createdAt: iso(0) } }],
    ['cursor extra key', { cursor: { createdAt: iso(0), id: 'r1', sub: SUB } }],
    ['cursor not an object', { cursor: 'r1' }],
    ['cursor with non-string id', { cursor: { createdAt: iso(0), id: 7 } }],
  ];
  it.each(bad)('refuses %s as INVALID_INPUT before any owner call (never throws)', async (_name, input) => {
    const { port, consentChanges } = portOf(async () => answer([R1]));
    const got = await consumeConsentChangesPage(port, input);
    expect(got).toEqual({ ok: false, reason: 'INVALID_INPUT' });
    expect(consentChanges).not.toHaveBeenCalled();
  });

  it('refuses hostile getters/Proxies as INVALID_INPUT without throwing or echoing a raw message', async () => {
    const hostileProxy = new Proxy({}, { ownKeys() { throw new Error('canary-proxy'); }, get() { throw new Error('canary-get'); } });
    const hostileGetter = { get limit() { throw new Error('canary-limit'); } };
    const hostileCursor = { cursor: new Proxy({}, { ownKeys() { throw new Error('canary-cursor'); } }) };
    for (const input of [hostileProxy, hostileGetter, hostileCursor]) {
      const { port, consentChanges } = portOf(async () => answer([R1]));
      const got = await consumeConsentChangesPage(port, input);
      expect(got).toEqual({ ok: false, reason: 'INVALID_INPUT' });
      expect(JSON.stringify(got)).not.toMatch(/canary/);
      expect(consentChanges).not.toHaveBeenCalled();
    }
  });

  it('treats an explicit null cursor and an explicit undefined limit as the defaults ({} and {cursor:null} are valid first-page inputs)', async () => {
    for (const input of [{ cursor: null }, { limit: undefined }, { cursor: undefined, limit: undefined }]) {
      const { port, consentChanges } = portOf(async () => answer([R1]));
      expect((await consumeConsentChangesPage(port, input)).ok).toBe(true);
      expect(consentChanges.mock.calls[0]![0]).toEqual({ limit: 100 });
    }
  });
});

describe('Q-706 fail closed: never throws, never a partial page, never ok on an unavailable or malformed owner', () => {
  it('a missing/unwired port or a missing consentChanges method is PORT_ERROR (never an empty feed)', async () => {
    const throwing = { get consentChanges() { throw new Error('canary'); } };
    for (const port of [undefined, {}, throwing]) {
      const got = await consumeConsentChangesPage(port as never, {});
      expect(got).toEqual({ ok: false, reason: 'PORT_ERROR' });
      expect(JSON.stringify(got)).not.toMatch(/canary/);
    }
  });

  it('a synchronous throw, a rejected promise or a sync-throwing method is PORT_ERROR with no raw message or cause', async () => {
    const cases = [
      { consentChanges: () => { throw new Error('canary-sync'); } },
      { consentChanges: async () => { throw new Error('canary-async'); } },
      { consentChanges: () => Promise.reject(new Error('canary-reject')) },
    ];
    for (const port of cases) {
      const got = await consumeConsentChangesPage(port as never, {});
      expect(got).toEqual({ ok: false, reason: 'PORT_ERROR' });
      expect(JSON.stringify(got)).not.toMatch(/canary/);
    }
  });

  it('a slow owner is TIMEOUT (bounded by 3000 ms default, small override for this synthetic test) and a later call still works', async () => {
    let slow = true;
    const port = {
      consentChanges: () => (slow ? new Promise(() => undefined) : Promise.resolve(answer([R1], false))),
    };
    const timed = await consumeConsentChangesPage(port, {}, { timeoutMs: 15 });
    expect(timed).toEqual({ ok: false, reason: 'TIMEOUT' });
    slow = false;
    const after = await consumeConsentChangesPage(port, {}, { timeoutMs: 100 });
    expect(after).toEqual({ ok: true, items: [R1], nextCursor: { createdAt: R1.at, id: R1.id }, hasMore: false });
  });

  const malformed: Array<[string, unknown]> = [
    ['null', null],
    ['array', []],
    ['empty object', {}],
    ['answer with extra key', { items: [], nextCursor: null, hasMore: false, total: 0 }],
    ['hasMore not boolean', { items: [R1], nextCursor: lastCursor([R1]), hasMore: 'no' }],
    ['items not array', { items: {}, nextCursor: null, hasMore: false }],
    ['row with extra field (source)', { items: [{ ...R1, source: 'app' }], nextCursor: lastCursor([R1]), hasMore: false }],
    ['row with extra field (ipHash)', { items: [{ ...R1, ipHash: 'h' }], nextCursor: lastCursor([R1]), hasMore: false }],
    ['row with bad purpose shape', { items: [{ ...R1, purpose: 'bad-purpose' }], nextCursor: lastCursor([R1]), hasMore: false }],
    ['row with non-boolean granted', { items: [{ ...R1, granted: 'yes' }], nextCursor: lastCursor([R1]), hasMore: false }],
    ['row with non-canonical at', { items: [{ ...R1, at: '2027-03-10T10:00:00Z' }], nextCursor: { createdAt: R1.at, id: R1.id }, hasMore: false }],
    ['row with blank sub', { items: [{ ...R1, sub: '   ' }], nextCursor: lastCursor([R1]), hasMore: false }],
    ['row with version too long', { items: [{ ...R1, version: 'x'.repeat(65) }], nextCursor: lastCursor([R1]), hasMore: false }],
    ['unordered rows (descending)', { items: [R2, R1], nextCursor: lastCursor([R2, R1]), hasMore: false }],
    ['duplicate rows (same id twice)', { items: [R1, R1], nextCursor: lastCursor([R1, R1]), hasMore: false }],
    ['nextCursor not the last row', { items: [R1, R2], nextCursor: { createdAt: R1.at, id: R1.id }, hasMore: false }],
    ['non-empty page with null nextCursor', { items: [R1], nextCursor: null, hasMore: false }],
    ['empty page with hasMore true', { items: [], nextCursor: null, hasMore: true }],
    ['more than 200 items', { items: Array.from({ length: 201 }, (_, i) => row(`r${String(i).padStart(3, '0')}`, new Date(Date.UTC(2027, 2, 10, 10, 0, i)).toISOString())), nextCursor: null, hasMore: false }],
  ];
  it.each(malformed)('refuses a malformed answer (%s) as MALFORMED_ANSWER with no partial page', async (_name, payload) => {
    const { port } = portOf(async () => payload);
    const got: ConsentChangesPageResult = await consumeConsentChangesPage(port, { limit: 200 });
    expect(got).toEqual({ ok: false, reason: 'MALFORMED_ANSWER' });
    expect('items' in got).toBe(false);
  });

  it('refuses an answer longer than the requested limit as MALFORMED_ANSWER (the owner page is bounded by the caller limit)', async () => {
    const { port } = portOf(async () => answer([R1, R2], false));
    expect(await consumeConsentChangesPage(port, { limit: 1 })).toEqual({ ok: false, reason: 'MALFORMED_ANSWER' });
  });

  it('refuses hasMore:true on a page that is not exactly the requested limit (never a silent skip or an endless page)', async () => {
    const partial = answer([R1], true, { createdAt: R1.at, id: R1.id });
    const { port } = portOf(async () => partial);
    expect(await consumeConsentChangesPage(port, { limit: 2 })).toEqual({ ok: false, reason: 'MALFORMED_ANSWER' });
    const full = portOf(async () => answer([R1, R2], true));
    expect((await consumeConsentChangesPage(full.port, { limit: 2 })).ok).toBe(true);
  });

  it('refuses rows that do not strictly advance past the requested cursor (at/before cursor, or equal createdAt with a lower id) as MALFORMED_ANSWER', async () => {
    const cursor: ConsentChangesCursor = { createdAt: R2.at, id: R2.id };
    for (const items of [[R2], [R1], [row('r1z', R2.at)]]) {
      const { port } = portOf(async () => answer(items, false));
      const got = await consumeConsentChangesPage(port, { cursor, limit: 5 });
      expect(got).toEqual({ ok: false, reason: 'MALFORMED_ANSWER' });
    }
    // equal createdAt with a HIGHER id is the valid tie-break continuation:
    const { port } = portOf(async () => answer([R3], false));
    expect((await consumeConsentChangesPage(port, { cursor, limit: 5 })).ok).toBe(true);
  });
});

describe('Q-706 DI adapter: patient-identity.consentChanges via PortClients, monolith owner fallback only without PortClients', () => {
  it('uses PortClients.get(patient-identity).consentChanges, caches the method handle (never the answer)', async () => {
    const consentChanges = jest.fn(async (_input: unknown) => answer([R1], false));
    const ports = { get: jest.fn((_port: unknown) => ({ consentChanges })) };
    const ref = { get: jest.fn((_token: unknown, _opts: unknown) => ports) };
    const patients = { consentChangesRead: jest.fn(async (_input: unknown) => answer([R2], false)) };
    const reader = new ConsentChangesReader(patients as never, ref as never);
    const first = await reader.page({ limit: 1 });
    expect(first).toEqual({ ok: true, items: [R1], nextCursor: { createdAt: R1.at, id: R1.id }, hasMore: false });
    expect(ref.get).toHaveBeenCalledWith(PortClients, { strict: false });
    expect(ports.get).toHaveBeenCalledWith('patient-identity');
    expect(consentChanges).toHaveBeenCalledWith({ limit: 1 });
    expect(patients.consentChangesRead).not.toHaveBeenCalled();
    await reader.page({ limit: 1 });
    expect(ports.get).toHaveBeenCalledTimes(1);
    expect(consentChanges).toHaveBeenCalledTimes(2);
  });

  it('with PortClients present but no consentChanges op on the handle it is PORT_ERROR and never a local fallback', async () => {
    const ports = { get: jest.fn(() => ({})) };
    const ref = { get: jest.fn(() => ports) };
    const patients = { consentChangesRead: jest.fn(async () => answer([R2], false)) };
    const reader = new ConsentChangesReader(patients as never, ref as never);
    expect(await reader.page({ limit: 1 })).toEqual({ ok: false, reason: 'PORT_ERROR' });
    expect(patients.consentChangesRead).not.toHaveBeenCalled();
  });

  it('falls back to the SHARED owner PatientService.consentChangesRead only when PortClients is absent or its lookup throws', async () => {
    for (const ref of [{ get: jest.fn(() => undefined) }, { get: jest.fn(() => { throw new Error('not registered'); }) }]) {
      const patients = { consentChangesRead: jest.fn(async (_input: unknown) => answer([R2], false)) };
      const reader = new ConsentChangesReader(patients as never, ref as never);
      const got = await consumeConsentChangesPage(reader, { limit: 1 });
      expect(got).toEqual({ ok: true, items: [R2], nextCursor: { createdAt: R2.at, id: R2.id }, hasMore: false });
      expect(patients.consentChangesRead).toHaveBeenCalledWith({ limit: 1 });
    }
  });

  it('a throwing owner fallback is PORT_ERROR, never a thrown exception', async () => {
    const ref = { get: jest.fn(() => undefined) };
    const patients = { consentChangesRead: jest.fn(async () => { throw new Error('canary-db'); }) };
    const reader = new ConsentChangesReader(patients as never, ref as never);
    const got = await reader.page({});
    expect(got).toEqual({ ok: false, reason: 'PORT_ERROR' });
    expect(JSON.stringify(got)).not.toMatch(/canary/);
  });

  it('Nest resolves ConsentChangesReader and CONSENT_CHANGES_READ_PORT; ConsentChangesModule provides both', async () => {
    const patients = { consentChangesRead: jest.fn(async () => answer([R1], false)) };
    const testing = await Test.createTestingModule({
      providers: [ConsentChangesReader, { provide: CONSENT_CHANGES_READ_PORT, useExisting: ConsentChangesReader }, { provide: PatientService, useValue: patients }],
    }).compile();
    const viaToken = testing.get<ConsentChangesReader>(CONSENT_CHANGES_READ_PORT);
    expect(viaToken).toBe(testing.get(ConsentChangesReader));
    expect(await viaToken.page({ limit: 1 })).toEqual({ ok: true, items: [R1], nextCursor: { createdAt: R1.at, id: R1.id }, hasMore: false });
    await testing.close();
    expect(ConsentChangesModule).toBeDefined();
  });
});

describe('Q-706 scope guard: unwired (no trigger behaviour change), no local ConsentRecord reach, single BC validator', () => {
  const here = __dirname;
  const api = resolve(here, '..', '..', '..');
  const adapter = readFileSync(resolve(here, 'consent-changes.ts'), 'utf8');

  it('the adapter holds no Prisma/ConsentRecord access and imports the BC answer validator (no forked parser)', () => {
    expect(adapter).not.toMatch(/\b(?:prisma|tx|db|client|trx)\s*\??\.\s*consentRecord\b/);
    expect(adapter).not.toMatch(/PrismaService|PrismaClient|ConsentRecord\b/);
    expect(adapter).toContain('parseConsentChangesAnswer');
    expect(adapter).toMatch(/from '@kiorly\/platform\/patient\/patient-public'/);
    expect(adapter).not.toMatch(/function\s+parseConsentChangesAnswer/);
  });

  // The `CONSENT_CHANGED` `return []` pause lives on the separate PR 731; on main the trigger still reads its owner rows directly.
  // This guard only proves that PR 740 adds NO wiring: no growth/automation or app module file references the adapter or the op.
  it('does NOT wire the feed into automation: no growth/automation or app module file consumes this adapter or the consentChanges op', () => {
    for (const f of ['growth/automation/automation-triggers.service.ts', 'growth/automation/automation.job.ts', 'growth/automation/journey.graph.ts', 'app.module.ts']) {
      const text = readFileSync(resolve(api, 'src', f), 'utf8');
      expect(text).not.toMatch(/consent-changes|ConsentChangesReader|consentChanges\b/);
    }
  });
});
