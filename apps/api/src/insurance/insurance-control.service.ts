import { Injectable } from '@nestjs/common';
import { insuranceAdapterSdk, insuranceCuracel } from '@kiorly/engines';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { INSURANCE_CONTROL_FLAG } from './insurance.constants';
import { PARTNER_REGISTRY } from './partner-registry.embed';

@Injectable()
export class InsuranceControlService {
  constructor(private readonly flags: FlagsService) {}

  private requireFlag() {
    return this.flags.assertEnabled(INSURANCE_CONTROL_FLAG);
  }

  async partners() {
    await this.requireFlag();
    return {
      updatedAt: PARTNER_REGISTRY.updatedAt,
      disclaimer: PARTNER_REGISTRY.disclaimer,
      partners: PARTNER_REGISTRY.partners,
      secrets: 'Credential values are never returned; configure secret: refs only.',
    };
  }

  async adapters() {
    await this.requireFlag();
    const adapters = insuranceCuracel.egyptDiscoveryAdapters();
    return {
      adapters: adapters.map((a) => ({
        adapterId: a.adapterId,
        partnerRef: a.partnerRef,
        label: a.label,
        lifecycle: a.lifecycle,
        operatingMode: a.operatingMode,
        protocols: a.protocols,
        markets: a.markets,
        capabilities: a.capabilities,
        credentialRefs: a.credentialRefs ?? [],
        notes: a.notes,
      })),
      capabilityCatalogue: [...insuranceAdapterSdk.INSURANCE_CAPABILITIES],
      disclaimer:
        'Fixture/manual adapters only. Curacel authenticated sandbox is EXTERNALLY_BLOCKED until credentials and founder approval.',
    };
  }

  async health() {
    await this.requireFlag();
    return {
      ok: true,
      curacelAuthenticated: false,
      reason: 'CREDENTIALS_MISSING',
      checkedAt: new Date().toISOString(),
    };
  }
}
