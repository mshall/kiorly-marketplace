import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * W451 (26 Dec 2026): SHRINK-ONLY register of the data-split cross-access models (Docs/DATA_SEPARATION_PLAN.md section 8, ranked removal plan).
 * `data-split report` lists every table that code of another database's zone reads or writes today (MEASURED on main 4afc8290: 18; this change makes it 17). Each row here is a debt:
 * a new model fails (route it through the owner port or an event, never add a row without a removal plan), and a row that is no longer true fails
 * until it is deleted, so the register can only shrink. It is not an exemption: nothing here is excluded from the boundary lints or the data-split gate.
 * Removed by W433 (PR 561, merged before this register): the four Growth provider follow-up and activity-policy models; BookingVisitAddress left earlier (address port).
 * Removed by W451: FlagDefinition (the two Growth market readers use `FlagsService.ownerMap()`, the flag service's own read of its table).
 * Removed by P12-13b: IdentityRelationship (Marketplace M1 to M4 moved to the scoped ZoneReads read and the patient-identity owner command; 17 -> 16 rows).
 * Removed by W1 comms slice 3 (Q-677): Message (Marketplace reads/writes now go through the comms owner port: CommsMessageReads over messageStatus/countRecent/markRead/requeueFailed).
 * Removed by W1 slice 3 (Q-702): DeviceToken (the six direct sites and the two EngagementService registry calls now go through the comms owner port: CommsDeviceRegistry over activeDevices/listDevices/devicesByIds/deviceById/revokeDevice).
 * Removed by W1 comms slice 2 (Q-677): CommunicationSuppression (super-admin suppression console and the WhatsApp STOP write now go through the comms owner port: CommsSuppressionAdmin over listSuppressions/suppressionStatus/addSuppression/liftSuppression).
 */
const API = path.resolve(__dirname, '..');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const load = async (f: string): Promise<Any> => import(pathToFileURL(path.join(API, 'scripts', f)).href);

// Removed by Q-309 (C10 S3b): ConsentRecord (4 effective-consent reads moved to patient-identity effectiveConsent port).
export const KNOWN_CROSS_ACCESS_MODELS: readonly string[] = [
  'AuditLog',
  'CareFamilyGrant',
  'CmsDamAsset',
  'CmsPublishStaging',
  'Dependant',
  'IdentityCredential',
  'IdentityMapping',
  'PatientProfile',
  'PaymentIntent',
  'SafetyAlert',
  'WebhookReceipt',
];

async function measured(): Promise<{ models: string[]; flagDefinitionSites: string[] }> {
  const lib = await load('data-split-lib.mjs');
  const a = lib.analyseCrossAccess(lib.buildPlacement());
  const models = Object.keys(a.cross).sort() as string[];
  const flagDefinitionSites = (Object.values(a.cross['FlagDefinition']?.foreign ?? {}) as Array<{ files: number }>).map((f) => String(f.files));
  return { models, flagDefinitionSites };
}

describe('W451 data-split cross-access register (shrink only)', () => {
  it('no new table is reached across databases, and every register row is still true', async () => {
    const { models } = await measured();
    expect(models.length).toBeGreaterThan(10); // fail closed on an empty scan
    const known = [...KNOWN_CROSS_ACCESS_MODELS].sort();
    expect({ newModels: models.filter((m) => !known.includes(m)) }).toEqual({ newModels: [] });
    expect({ staleRows: known.filter((m) => !models.includes(m)) }).toEqual({ staleRows: [] });
  });

  it('the register is duplicate free and sorted', () => {
    expect(new Set(KNOWN_CROSS_ACCESS_MODELS).size).toBe(KNOWN_CROSS_ACCESS_MODELS.length);
    expect([...KNOWN_CROSS_ACCESS_MODELS]).toEqual([...KNOWN_CROSS_ACCESS_MODELS].sort());
  });

  it('FlagDefinition is read only through the flag service, never through the Prisma delegate of a marketplace module', async () => {
    const { flagDefinitionSites } = await measured();
    expect(flagDefinitionSites).toEqual([]);
  });
});
