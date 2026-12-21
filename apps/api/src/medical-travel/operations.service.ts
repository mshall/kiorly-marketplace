import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@kiorly/prisma-client';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { PrismaService, type Tx } from '@kiorly/platform/prisma/prisma.service';
import { DISRUPTIVE, dependentsOf } from './medical-travel.rules';
import { MONEY, type AgencyRole } from './medical-travel.policy';

type J = Prisma.InputJsonValue;
const date = (s?: string) => (s ? new Date(s) : null);
const money = (role: AgencyRole) => MONEY.includes(role);

/**
 * The agency's own operations: private suppliers and contracts, trips, itinerary, accommodation, fleet and dispatch.
 * Everything is filtered by agency id. Nothing here reads or writes medical readiness, and nothing books or pays an outside supplier:
 * a status such as CONFIRMED is what agency staff recorded, with their evidence reference.
 */
@Injectable()
export class OperationsService {
  constructor(private readonly prisma: PrismaService) {}

  // ── suppliers and their contracts (rates are for money roles only) ─────────

  async createSupplier(agencyId: string, input: { kind: string; name: string; city?: string; contact?: string }) {
    return this.prisma.travelSupplier.create({ data: { ...input, agencyId } });
  }

  async suppliers(agencyId: string, role: AgencyRole, kind?: string) {
    const rows = await this.prisma.travelSupplier.findMany({ where: { agencyId, ...(kind ? { kind } : {}) }, orderBy: { name: 'asc' }, take: 300 });
    const contracts = await this.prisma.travelSupplierContract.findMany({ where: { agencyId, supplierId: { in: rows.map((r) => r.id) } }, orderBy: { version: 'desc' } });
    return rows.map((r) => ({ ...r, contracts: contracts.filter((c) => c.supplierId === r.id).map((c) => (money(role) ? c : { ...c, ratesJson: [], paymentTerms: null, liabilityTerms: null })) }));
  }

  private async supplier(agencyId: string, id: string, kind?: string) {
    const s = await this.prisma.travelSupplier.findFirst({ where: { id, agencyId } });
    if (!s) throw notFound('SUPPLIER_NOT_FOUND', 'Supplier not found');
    if (kind && s.kind !== kind) throw badRequest('SUPPLIER_KIND_MISMATCH', `This needs a ${kind} supplier`);
    if (!s.active) throw conflict('SUPPLIER_SUSPENDED', 'The supplier is suspended');
    return s;
  }

  async setSupplierActive(agencyId: string, id: string, active: boolean) {
    const res = await this.prisma.travelSupplier.updateMany({ where: { id, agencyId }, data: { active } });
    if (!res.count) throw notFound('SUPPLIER_NOT_FOUND', 'Supplier not found');
    return { id, active };
  }

  /** Terms change by adding a version; earlier versions are kept. */
  async addContract(u: AuthUser, agencyId: string, supplierId: string, input: { serviceScope: string; rates?: unknown[]; availabilityRules?: string; paymentTerms?: string; cancellationTerms?: string; slaTerms?: string; liabilityTerms?: string; documentRefs?: string[]; validFrom: string; validTo?: string }) {
    await this.supplier(agencyId, supplierId);
    const { rates, validFrom, validTo, ...rest } = input;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`travel-contract:${supplierId}`}))`;
      const previous = await tx.travelSupplierContract.findFirst({ where: { supplierId }, orderBy: { version: 'desc' } });
      await tx.travelSupplierContract.updateMany({ where: { supplierId, status: 'ACTIVE' }, data: { status: 'SUPERSEDED' } });
      return tx.travelSupplierContract.create({ data: { ...rest, agencyId, supplierId, version: (previous?.version ?? 0) + 1, ratesJson: (rates ?? []) as J, validFrom: new Date(validFrom), validTo: date(validTo), createdBy: u.sub } });
    });
  }

  async setContractStatus(agencyId: string, id: string, status: 'SUSPENDED' | 'ACTIVE' | 'TERMINATED') {
    const res = await this.prisma.travelSupplierContract.updateMany({ where: { id, agencyId, status: { notIn: ['SUPERSEDED', 'TERMINATED'] } }, data: { status } });
    if (!res.count) throw notFound('CONTRACT_NOT_FOUND', 'No open contract with that id');
    return { id, status };
  }

  private async liveContract(agencyId: string, supplierId: string, at: Date) {
    const c = await this.prisma.travelSupplierContract.findFirst({ where: { agencyId, supplierId, status: 'ACTIVE', validFrom: { lte: at }, OR: [{ validTo: null }, { validTo: { gte: at } }] } });
    if (!c) throw conflict('SUPPLIER_CONTRACT_REQUIRED', 'The supplier has no active contract for that date');
    return c;
  }

  private async assertNotBlocked(agencyId: string, supplierId: string, from: Date, to: Date) {
    const block = await this.prisma.travelSupplierBlock.findFirst({ where: { agencyId, supplierId, startsAt: { lt: to }, endsAt: { gt: from } } });
    if (block) throw conflict('SUPPLIER_UNAVAILABLE', 'The supplier is marked unavailable for those dates');
  }

  // ── trips ─────────────────────────────────────────────────────────────────

  async trip(agencyId: string, id: string) {
    const t = await this.prisma.travelTrip.findFirst({ where: { id, agencyId } });
    if (!t) throw notFound('TRIP_NOT_FOUND', 'Trip not found');
    return t;
  }

  /** A trip for the agency's own customer. Marketplace trips are opened by the patient's acceptance, never by hand. */
  async createTrip(u: AuthUser, agencyId: string, input: { travellerName: string; leadId?: string; companions?: number; language?: string }) {
    if (input.leadId && !(await this.prisma.travelLead.findFirst({ where: { id: input.leadId, agencyId } }))) throw notFound('LEAD_NOT_FOUND', 'Lead not found');
    return this.prisma.travelTrip.create({ data: { ...input, agencyId, reference: `TRP-${randomUUID().slice(0, 8).toUpperCase()}`, coordinatorSub: u.sub, createdBy: u.sub } });
  }

  async trips(agencyId: string, status?: string) {
    const rows = await this.prisma.travelTrip.findMany({ where: { agencyId, ...(status ? { status } : {}) }, orderBy: { updatedAt: 'desc' }, take: 200 });
    return rows.map(({ patientSub: _p, ...r }) => r);
  }

  async updateTrip(agencyId: string, id: string, input: { status?: string; coordinatorSub?: string; handoverNote?: string; companions?: number }) {
    await this.trip(agencyId, id);
    if (input.coordinatorSub) {
      const m = await this.prisma.travelAgencyMember.findUnique({ where: { agencyId_sub: { agencyId, sub: input.coordinatorSub } } });
      if (!m?.active || m.role === 'DRIVER') throw badRequest('COORDINATOR_NOT_MEMBER', 'The coordinator must be an active office member of the agency');
    }
    const { patientSub: _p, ...row } = await this.prisma.travelTrip.update({ where: { id }, data: input });
    return row;
  }

  async tripDetail(agencyId: string, id: string, role: AgencyRole) {
    const { patientSub: _p, ...t } = await this.trip(agencyId, id);
    const [items, accommodation, dispatch, clinical, booking] = await Promise.all([
      this.prisma.travelItineraryItem.findMany({ where: { agencyId, tripId: id }, orderBy: { startsAt: 'asc' } }),
      this.prisma.travelAccommodation.findMany({ where: { agencyId, tripId: id }, orderBy: { checkIn: 'asc' } }),
      this.prisma.travelDispatch.findMany({ where: { agencyId, tripId: id }, orderBy: { startsAt: 'asc' } }),
      t.surgicalCaseId ? this.prisma.surgicalCase.findUnique({ where: { id: t.surgicalCaseId }, select: { medicalReadiness: true, journeyStatus: true } }) : null,
      t.surgicalCaseId ? this.prisma.surgicalBookingRequest.findUnique({ where: { caseId: t.surgicalCaseId }, select: { status: true } }) : null,
    ]);
    const hide = <T extends object>(rows: T[], keys: string[]) => (money(role) ? rows : rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !keys.includes(k)))));
    return {
      ...t, items, accommodation: hide(accommodation, ['rateMinor', 'invoiceMinor', 'invoiceRef', 'invoiceDueAt', 'invoicePaidAt']), dispatch: hide(dispatch, ['expenseMinor']),
      // read-only and minimal: whether the clinicians have cleared the patient, decided only by them
      clinical: clinical ? { medicallyReady: clinical.medicalReadiness === 'APPROVED', journeyStatus: clinical.journeyStatus, hospitalConfirmation: booking?.status ?? null } : null,
      ...(money(role) ? { expensesMinor: accommodation.reduce((s, a) => s + (a.invoiceMinor ?? 0), 0) + dispatch.reduce((s, d) => s + (d.expenseMinor ?? 0), 0) } : {}),
    };
  }

  // ── itinerary ─────────────────────────────────────────────────────────────

  async addItem(u: AuthUser, agencyId: string, tripId: string, input: { kind: string; title: string; responsibleKind: string; responsibleRef?: string; startsAt: string; endsAt?: string; location?: string; dependsOn?: string[]; instructions?: string }) {
    await this.trip(agencyId, tripId);
    const dependsOn = input.dependsOn ?? [];
    if (dependsOn.length && (await this.prisma.travelItineraryItem.count({ where: { id: { in: dependsOn }, tripId, agencyId } })) !== dependsOn.length) throw badRequest('DEPENDENCY_NOT_IN_TRIP', 'Dependencies must be items of this trip');
    const { startsAt, endsAt, ...rest } = input;
    return this.prisma.travelItineraryItem.create({ data: { ...rest, dependsOn, agencyId, tripId, startsAt: new Date(startsAt), endsAt: date(endsAt), historyJson: [{ at: new Date().toISOString(), by: u.sub, change: 'CREATED' }] } });
  }

  async changeItem(u: AuthUser, agencyId: string, id: string, input: { status?: string; startsAt?: string; endsAt?: string; location?: string; confirmationRef?: string; instructions?: string; reason?: string }) {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.travelItineraryItem.findFirst({ where: { id, agencyId } });
      if (!found) throw notFound('ITEM_NOT_FOUND', 'Itinerary item not found');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`travel-trip:${found.tripId}`}))`;
      const item = await tx.travelItineraryItem.findUniqueOrThrow({ where: { id } });
      if (input.status === 'CONFIRMED' && !(input.confirmationRef || item.confirmationRef)) throw badRequest('CONFIRMATION_EVIDENCE_REQUIRED', 'A confirmed item needs a confirmation reference');
      const moved = !!input.startsAt && new Date(input.startsAt).getTime() !== item.startsAt.getTime();
      if ((moved || (input.status && DISRUPTIVE.has(input.status))) && !input.reason) throw badRequest('CHANGE_REASON_REQUIRED', 'Say why the plan changed');
      const { reason, startsAt, endsAt, ...rest } = input;
      const history = [...(item.historyJson as unknown[]), { at: new Date().toISOString(), by: u.sub, from: { status: item.status, startsAt: item.startsAt.toISOString() }, to: { status: input.status ?? item.status, startsAt: startsAt ?? item.startsAt.toISOString() }, reason: reason ?? null }];
      const row = await tx.travelItineraryItem.update({ where: { id }, data: { ...rest, ...(startsAt ? { startsAt: new Date(startsAt) } : {}), ...(endsAt ? { endsAt: new Date(endsAt) } : {}), atRisk: input.status === 'CONFIRMED' ? false : item.atRisk, historyJson: history as J } });
      let affected: string[] = [];
      if (moved || (input.status && DISRUPTIVE.has(input.status))) {
        affected = dependentsOf(await tx.travelItineraryItem.findMany({ where: { tripId: item.tripId }, select: { id: true, dependsOn: true } }), id);
        await tx.travelItineraryItem.updateMany({ where: { id: { in: affected }, status: { notIn: ['DONE', 'CANCELLED'] } }, data: { atRisk: true } });
      }
      return { ...row, affectedItemIds: affected };
    });
  }

  // ── accommodation ─────────────────────────────────────────────────────────

  async requestAccommodation(u: AuthUser, agencyId: string, tripId: string, input: { supplierId: string; roomCategory: string; checkIn: string; checkOut: string; companionRooms?: number; rateMinor?: number; currency?: string }) {
    await this.trip(agencyId, tripId);
    await this.supplier(agencyId, input.supplierId, 'HOTEL');
    const checkIn = new Date(input.checkIn);
    const checkOut = new Date(input.checkOut);
    if (!(checkOut > checkIn)) throw badRequest('STAY_DATES_INVALID', 'check-out must be after check-in');
    await this.liveContract(agencyId, input.supplierId, checkIn);
    await this.assertNotBlocked(agencyId, input.supplierId, checkIn, checkOut);
    return this.prisma.travelAccommodation.create({ data: { ...input, checkIn, checkOut, agencyId, tripId, createdBy: u.sub } });
  }

  async changeAccommodation(agencyId: string, id: string, input: { status?: string; bookingRef?: string; checkOut?: string; invoiceRef?: string; invoiceMinor?: number; invoiceDueAt?: string; invoicePaidAt?: string }) {
    const row = await this.prisma.travelAccommodation.findFirst({ where: { id, agencyId } });
    if (!row) throw notFound('ACCOMMODATION_NOT_FOUND', 'Accommodation request not found');
    const next: Record<string, string[]> = { REQUESTED: ['CONFIRMED', 'CANCELLED'], CONFIRMED: ['CHECKED_IN', 'CANCELLED'], CHECKED_IN: ['CHECKED_OUT'], CHECKED_OUT: [], CANCELLED: [] };
    if (input.status && !next[row.status]?.includes(input.status)) throw conflict('ACCOMMODATION_TRANSITION', `Cannot go from ${row.status} to ${input.status}`);
    if (input.status === 'CONFIRMED' && !(input.bookingRef || row.bookingRef)) throw badRequest('CONFIRMATION_EVIDENCE_REQUIRED', "A confirmed stay needs the hotel's booking reference");
    if (input.checkOut && !(new Date(input.checkOut) > row.checkIn)) throw badRequest('STAY_DATES_INVALID', 'check-out must be after check-in');
    return this.prisma.travelAccommodation.update({ where: { id }, data: { ...input, ...(input.checkOut ? { checkOut: new Date(input.checkOut) } : {}), ...(input.invoiceDueAt ? { invoiceDueAt: new Date(input.invoiceDueAt) } : {}), ...(input.invoicePaidAt ? { invoicePaidAt: new Date(input.invoicePaidAt) } : {}) } });
  }

  // ── fleet, drivers, dispatch ──────────────────────────────────────────────

  addVehicle(agencyId: string, input: { plate: string; category: string; capacity: number; documentsValidTo?: string; maintenanceDueAt?: string }) {
    return this.prisma.travelVehicle.create({ data: { ...input, documentsValidTo: date(input.documentsValidTo), maintenanceDueAt: date(input.maintenanceDueAt), agencyId } });
  }

  async updateVehicle(agencyId: string, id: string, input: { status?: string; documentsValidTo?: string; maintenanceDueAt?: string }) {
    const res = await this.prisma.travelVehicle.updateMany({ where: { id, agencyId }, data: { ...(input.status ? { status: input.status } : {}), ...(input.documentsValidTo ? { documentsValidTo: new Date(input.documentsValidTo) } : {}), ...(input.maintenanceDueAt ? { maintenanceDueAt: new Date(input.maintenanceDueAt) } : {}) } });
    if (!res.count) throw notFound('VEHICLE_NOT_FOUND', 'Vehicle not found');
    return this.prisma.travelVehicle.findUniqueOrThrow({ where: { id } });
  }

  async addDriver(agencyId: string, input: { name: string; phone?: string; sub?: string; licenceValidTo?: string }) {
    if (input.sub) {
      const m = await this.prisma.travelAgencyMember.findUnique({ where: { agencyId_sub: { agencyId, sub: input.sub } } });
      if (!m?.active || m.role !== 'DRIVER') throw badRequest('DRIVER_NOT_MEMBER', 'Link only an account added to the agency with the DRIVER role');
    }
    return this.prisma.travelDriver.create({ data: { ...input, licenceValidTo: date(input.licenceValidTo), agencyId } });
  }

  async fleet(agencyId: string) {
    const [vehicles, drivers] = await Promise.all([
      this.prisma.travelVehicle.findMany({ where: { agencyId }, orderBy: { plate: 'asc' } }),
      this.prisma.travelDriver.findMany({ where: { agencyId }, orderBy: { name: 'asc' } }),
    ]);
    return { vehicles, drivers };
  }

  private async assertResources(tx: Tx, agencyId: string, d: { vehicleId?: string | null; driverId?: string | null; startsAt: Date; endsAt: Date; passengers: number }, except?: string) {
    const clash = (where: object) => tx.travelDispatch.findFirst({ where: { agencyId, ...where, ...(except ? { id: { not: except } } : {}), status: { notIn: ['CANCELLED', 'COMPLETED'] }, startsAt: { lt: d.endsAt }, endsAt: { gt: d.startsAt } } });
    if (d.vehicleId) {
      const v = await tx.travelVehicle.findFirst({ where: { id: d.vehicleId, agencyId } });
      if (!v) throw notFound('VEHICLE_NOT_FOUND', 'Vehicle not found');
      if (v.status !== 'AVAILABLE') throw conflict('VEHICLE_UNAVAILABLE', `Vehicle is ${v.status}`);
      if (v.documentsValidTo && v.documentsValidTo < d.endsAt) throw conflict('VEHICLE_DOCUMENTS_EXPIRED', 'Vehicle documents are not valid for that time');
      if (v.capacity < d.passengers) throw conflict('VEHICLE_CAPACITY', 'The vehicle is too small');
      if (await clash({ vehicleId: v.id })) throw conflict('VEHICLE_DOUBLE_BOOKED', 'The vehicle already has a task at that time');
    }
    if (d.driverId) {
      const r = await tx.travelDriver.findFirst({ where: { id: d.driverId, agencyId, active: true } });
      if (!r) throw notFound('DRIVER_NOT_FOUND', 'Driver not found');
      if (r.licenceValidTo && r.licenceValidTo < d.endsAt) throw conflict('DRIVER_LICENCE_EXPIRED', "The driver's licence is not valid for that time");
      if (await clash({ driverId: r.id })) throw conflict('DRIVER_DOUBLE_BOOKED', 'The driver already has a task at that time');
    }
  }

  /** By the agency's own vehicle and driver, or by a contracted transport supplier. Never both. */
  async dispatch(u: AuthUser, agencyId: string, tripId: string, input: { kind: string; pickup: string; dropoff: string; startsAt: string; endsAt: string; passengers?: number; vehicleId?: string; driverId?: string; supplierId?: string; flightRef?: string; notes?: string }) {
    await this.trip(agencyId, tripId);
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (!(endsAt > startsAt)) throw badRequest('TASK_TIMES_INVALID', 'the task must end after it starts');
    if (input.supplierId && (input.vehicleId || input.driverId)) throw badRequest('TRANSPORT_MODE', 'Use either your own fleet or a supplier');
    if (!input.supplierId && !(input.vehicleId && input.driverId)) throw badRequest('TRANSPORT_MODE', 'Choose a vehicle and a driver, or a supplier');
    if (input.supplierId) {
      await this.supplier(agencyId, input.supplierId, 'TRANSPORT');
      await this.liveContract(agencyId, input.supplierId, startsAt);
      await this.assertNotBlocked(agencyId, input.supplierId, startsAt, endsAt);
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`travel-fleet:${agencyId}`}))`;
      await this.assertResources(tx, agencyId, { vehicleId: input.vehicleId, driverId: input.driverId, startsAt, endsAt, passengers: input.passengers ?? 1 });
      return tx.travelDispatch.create({ data: { ...input, startsAt, endsAt, agencyId, tripId, createdBy: u.sub } });
    });
  }

  async changeDispatch(agencyId: string, id: string, input: { status?: string; startsAt?: string; endsAt?: string; vehicleId?: string; driverId?: string; expenseMinor?: number; incident?: string }) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`travel-fleet:${agencyId}`}))`;
      const row = await tx.travelDispatch.findFirst({ where: { id, agencyId } });
      if (!row) throw notFound('TASK_NOT_FOUND', 'Task not found');
      if (['COMPLETED', 'CANCELLED'].includes(row.status) && (input.status || input.startsAt || input.vehicleId || input.driverId)) throw conflict('TASK_CLOSED', `Task is ${row.status}`);
      const next = { ...row, ...input, startsAt: input.startsAt ? new Date(input.startsAt) : row.startsAt, endsAt: input.endsAt ? new Date(input.endsAt) : row.endsAt };
      if (!(next.endsAt > next.startsAt)) throw badRequest('TASK_TIMES_INVALID', 'the task must end after it starts');
      if (input.startsAt || input.endsAt || input.vehicleId || input.driverId) {
        if (row.supplierId && (input.vehicleId || input.driverId)) throw badRequest('TRANSPORT_MODE', 'This task is with a supplier');
        await this.assertResources(tx, agencyId, next, id);
      }
      return tx.travelDispatch.update({ where: { id }, data: { ...input, startsAt: next.startsAt, endsAt: next.endsAt } });
    });
  }

  async board(agencyId: string, role: AgencyRole, from: Date, to: Date) {
    const rows = await this.prisma.travelDispatch.findMany({ where: { agencyId, startsAt: { gte: from, lt: to } }, orderBy: { startsAt: 'asc' }, take: 300 });
    return money(role) ? rows : rows.map(({ expenseMinor: _e, ...r }) => r);
  }

  // ── driver view: own tasks only, only what the drive needs ────────────────

  private async myDriver(u: AuthUser, agencyId: string) {
    const d = await this.prisma.travelDriver.findFirst({ where: { agencyId, sub: u.sub, active: true } });
    if (!d) throw notFound('DRIVER_NOT_FOUND', 'No driver record is linked to this account');
    return d;
  }

  async myTasks(u: AuthUser, agencyId: string) {
    const d = await this.myDriver(u, agencyId);
    const rows = await this.prisma.travelDispatch.findMany({ where: { agencyId, driverId: d.id, status: { notIn: ['CANCELLED'] }, endsAt: { gte: new Date(Date.now() - 24 * 3_600_000) } }, orderBy: { startsAt: 'asc' }, take: 50 });
    const trips = await this.prisma.travelTrip.findMany({ where: { id: { in: rows.map((r) => r.tripId) } }, select: { id: true, travellerName: true, language: true } });
    return rows.map((r) => ({ id: r.id, kind: r.kind, pickup: r.pickup, dropoff: r.dropoff, startsAt: r.startsAt, endsAt: r.endsAt, passengers: r.passengers, flightRef: r.flightRef, status: r.status, traveller: trips.find((t) => t.id === r.tripId)?.travellerName ?? '', language: trips.find((t) => t.id === r.tripId)?.language ?? 'en' }));
  }

  async driverUpdate(u: AuthUser, agencyId: string, id: string, input: { status?: 'EN_ROUTE' | 'ON_BOARD' | 'COMPLETED'; incident?: string }) {
    const d = await this.myDriver(u, agencyId);
    const res = await this.prisma.travelDispatch.updateMany({ where: { id, agencyId, driverId: d.id, status: { notIn: ['COMPLETED', 'CANCELLED'] } }, data: input });
    if (!res.count) throw notFound('TASK_NOT_FOUND', 'No open task of yours with that id');
    return { id, ...input };
  }

  // ── coordinator workspace ─────────────────────────────────────────────────

  async workspace(u: AuthUser, agencyId: string) {
    const now = new Date();
    const dayEnd = new Date(now.getTime() + 36 * 3_600_000);
    const trips = await this.prisma.travelTrip.findMany({ where: { agencyId, status: { notIn: ['CLOSED', 'CANCELLED'] } }, take: 500 });
    const mine = new Set(trips.filter((t) => t.coordinatorSub === u.sub).map((t) => t.id));
    const [today, atRisk, followUps, openInquiries] = await Promise.all([
      this.prisma.travelItineraryItem.findMany({ where: { agencyId, startsAt: { gte: new Date(now.getTime() - 12 * 3_600_000), lt: dayEnd }, status: { notIn: ['DONE', 'CANCELLED'] } }, orderBy: { startsAt: 'asc' }, take: 100 }),
      this.prisma.travelItineraryItem.findMany({ where: { agencyId, OR: [{ atRisk: true }, { status: { in: ['DELAYED', 'MISSED'] } }] }, take: 100 }),
      this.prisma.travelLeadActivity.findMany({ where: { agencyId, kind: 'TASK', doneAt: null, dueAt: { lte: dayEnd } }, orderBy: { dueAt: 'asc' }, take: 100 }),
      this.prisma.travelInquiry.count({ where: { agencyId, status: 'OPEN' } }),
    ]);
    const workload = new Map<string, number>();
    for (const t of trips) workload.set(t.coordinatorSub ?? 'unassigned', (workload.get(t.coordinatorSub ?? 'unassigned') ?? 0) + 1);
    return {
      myTripIds: [...mine], today, atRisk, followUps, openInquiries,
      workload: [...workload].map(([coordinatorSub, openTrips]) => ({ coordinatorSub, openTrips })),
    };
  }

  // ── traveller view ────────────────────────────────────────────────────────

  async travellerTrips(u: AuthUser) {
    const trips = await this.prisma.travelTrip.findMany({ where: { patientSub: u.sub }, orderBy: { createdAt: 'desc' }, take: 20 });
    const ids = trips.map((t) => t.id);
    const [agencies, items, stays] = await Promise.all([
      this.prisma.travelAgency.findMany({ where: { id: { in: trips.map((t) => t.agencyId) } } }),
      this.prisma.travelItineraryItem.findMany({ where: { tripId: { in: ids } }, orderBy: { startsAt: 'asc' } }),
      this.prisma.travelAccommodation.findMany({ where: { tripId: { in: ids } }, orderBy: { checkIn: 'asc' } }),
    ]);
    return trips.map((t) => {
      const a = agencies.find((x) => x.id === t.agencyId)!;
      return {
        id: t.id, reference: t.reference, status: t.status, surgicalCaseId: t.surgicalCaseId,
        responsibleAgency: { nameEn: a.nameEn, nameAr: a.nameAr, supportContact: a.supportContact },
        itinerary: items.filter((i) => i.tripId === t.id).map((i) => ({ id: i.id, kind: i.kind, title: i.title, status: i.status, startsAt: i.startsAt, endsAt: i.endsAt, location: i.location, instructions: i.instructions, atRisk: i.atRisk })),
        accommodation: stays.filter((s) => s.tripId === t.id).map((s) => ({ roomCategory: s.roomCategory, checkIn: s.checkIn, checkOut: s.checkOut, status: s.status, bookingRef: s.status === 'REQUESTED' ? null : s.bookingRef })),
      };
    });
  }
}
