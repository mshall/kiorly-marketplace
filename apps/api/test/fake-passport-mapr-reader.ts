import type { PassportMaprRecord } from '../src/ops/control-center-seat-assignment-apply';
import type { PassportMaprReader } from '../src/ops/control-center-seat-assignment-passport';

/**
 * Integration-test Passport MAPR reader — authoritative records only; never trusts HTTP body attestations.
 */
export class FakePassportMaprReader implements PassportMaprReader {
  private readonly records = new Map<string, PassportMaprRecord>();

  seed(record: PassportMaprRecord) {
    this.records.set(record.approvalId, record);
  }

  clear() {
    this.records.clear();
  }

  async fetchApproval(approvalId: string): Promise<PassportMaprRecord> {
    const rec = this.records.get(approvalId);
    if (!rec) throw new Error(`FakePassportMaprReader: no record for ${approvalId}`);
    return rec;
  }
}