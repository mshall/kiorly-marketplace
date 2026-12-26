// node --test scripts/delegate-access.test.mjs   (W783, AH-C2 R2). Red-first on the direct-only scanner: every non-direct case below returned nothing before delegate-access.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { delegateRefs, clientNames } from './delegate-access.mjs';

const OPS = 'findMany|findFirst|create|update|upsert|delete|count|groupBy';
const dm = new Map([['refundDestinationChoice', 'RefundDestinationChoice'], ['verticalBooking', 'VerticalBooking'], ['booking', 'Booking']]);
const refs = (src) => delegateRefs(src, dm, OPS).map((r) => `${r.model}:${r.op}:${r.form}`).sort();

test('direct form is unchanged', () => {
  assert.deepEqual(refs('await this.prisma.booking.findMany({});\nawait tx.booking.update({});'), ['Booking:findMany:direct', 'Booking:update:direct']);
});
test('alias of this.prisma (const p = this.prisma)', () => {
  assert.deepEqual(refs('const p = this.prisma;\nconst r = await p.verticalBooking.findMany({});'), ['VerticalBooking:findMany:alias']);
});
test('alias with a cast, and an alias of an alias', () => {
  assert.deepEqual(refs('const t = tx as Tx;\nconst u = t;\nawait u.refundDestinationChoice.create({});'), ['RefundDestinationChoice:create:alias']);
});
test('transaction callback parameter, arrow with and without parentheses', () => {
  assert.deepEqual(refs('await this.prisma.$transaction(async (t) => { await t.refundDestinationChoice.create({}); });'), ['RefundDestinationChoice:create:alias']);
  assert.deepEqual(refs('await this.prisma.$transaction(async t => t.booking.count({}));'), ['Booking:count:alias']);
});
test('parameter typed as a client', () => {
  assert.deepEqual(refs('async f(c: Prisma.TransactionClient) { return c.booking.groupBy({}); }'), ['Booking:groupBy:alias']);
});
test('delegate passed as a value has no operation', () => {
  assert.deepEqual(refs("this.reads.provide('RefundDestinationChoice', this.prisma.refundDestinationChoice);"), ['RefundDestinationChoice:null:value']);
});
test('negative: an unrelated object member named like an alias or a delegate is not a reach', () => {
  assert.deepEqual(refs('const p = 5;\nfoo.p.booking.findMany({});\nthis.cache.booking.findMany({});\nconst x = other.booking;'), []);
});
test('negative: a name that is not an alias of a client', () => {
  assert.deepEqual(refs('const p = somethingElse;\np.booking.findMany({});'), []);
  assert.deepEqual(refs('await this.prisma.$transaction([a, b]);\nops.booking.findMany({});'), []);
});
test('negative: a method called like a delegate is not a reach', () => {
  assert.deepEqual(refs('this.verticalBooking();\nthis.refundDestinationChoice.create({});'), []);
});
test('clientNames always includes the bases', () => {
  assert.ok(['prisma', 'tx', 'db', 'client', 'trx'].every((n) => clientNames('').has(n)));
});
