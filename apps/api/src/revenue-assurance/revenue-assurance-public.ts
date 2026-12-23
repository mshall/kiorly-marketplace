/** Public interface of revenue assurance. Other modules import only from here. */
export { RevenueAssuranceModule } from './revenue-assurance.module';
export { RaCoreService } from './ra-core.service';
export { RaFinanceService, SURGICAL_FEE_ACCOUNT } from './ra-finance.service';
export { RaOversightService } from './ra-oversight.service';
export { RaAgencyService } from './ra-agency.service';
export { RA_FLAG } from './ra.shared';
export { SOURCES as ACQUISITION_SOURCES, type Source as AcquisitionSource } from './ra-rules';
export { RaFeeCaptureHandle } from './ra-fee-capture.handle';
