import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsISO8601, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

/** Allowlisted request bodies (the global pipe strips anything else). Resource ids come from the route; actors from the token. */
const REF = /^[A-Za-z0-9_.:-]{1,80}$/;
export class AgencyRegisterDto {
  @Matches(/^[A-Z]{2}$/) country!: string;
  @IsString() @MaxLength(200) legalName!: string;
  @IsString() @MaxLength(200) nameEn!: string;
  @IsString() @MaxLength(200) nameAr!: string;
  @IsString() @MaxLength(120) licenceAuthority!: string;
  @IsString() @MaxLength(80) licenceNumber!: string;
  @IsOptional() @IsString() @MaxLength(500) licenceScope?: string;
  @IsOptional() @IsISO8601() licenceValidTo?: string;
  @IsOptional() @IsString() @MaxLength(200) insuranceEvidenceRef?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(120, { each: true }) languages?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(60) @IsString({ each: true }) @MaxLength(120, { each: true }) sourceMarkets?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(60) @IsString({ each: true }) @MaxLength(120, { each: true }) destinations?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(120, { each: true }) services?: string[];
  @IsOptional() @IsString() @MaxLength(200) supportContact?: string;
  @IsOptional() @IsIn(['STANDALONE','MARKETPLACE','WHITE_LABEL','ENTERPRISE']) operatingMode?: 'STANDALONE' | 'MARKETPLACE' | 'WHITE_LABEL' | 'ENTERPRISE';
  @IsOptional() @Matches(/^[A-Z]{2}$/) market?: string;
}
export class AgencyUpdateDto {
  @IsOptional() @Matches(/^[A-Z]{2}$/) country?: string;
  @IsOptional() @IsString() @MaxLength(200) legalName?: string;
  @IsOptional() @IsString() @MaxLength(200) nameEn?: string;
  @IsOptional() @IsString() @MaxLength(200) nameAr?: string;
  @IsOptional() @IsString() @MaxLength(120) licenceAuthority?: string;
  @IsOptional() @IsString() @MaxLength(80) licenceNumber?: string;
  @IsOptional() @IsString() @MaxLength(500) licenceScope?: string;
  @IsOptional() @IsISO8601() licenceValidTo?: string;
  @IsOptional() @IsString() @MaxLength(200) insuranceEvidenceRef?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(120, { each: true }) languages?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(60) @IsString({ each: true }) @MaxLength(120, { each: true }) sourceMarkets?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(60) @IsString({ each: true }) @MaxLength(120, { each: true }) destinations?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(120, { each: true }) services?: string[];
  @IsOptional() @IsString() @MaxLength(200) supportContact?: string;
  @IsOptional() @IsIn(['STANDALONE','MARKETPLACE','WHITE_LABEL','ENTERPRISE']) operatingMode?: 'STANDALONE' | 'MARKETPLACE' | 'WHITE_LABEL' | 'ENTERPRISE';
  @IsOptional() @Matches(/^[A-Z]{2}$/) market?: string;
}
export class AgencyDecisionDto {
  @IsIn(['APPROVED','REJECTED','SUSPENDED']) decision!: 'APPROVED' | 'REJECTED' | 'SUSPENDED';
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
  @IsOptional() @IsString() @MaxLength(120) agreementRef?: string;
}
export class MemberDto {
  @Matches(REF) sub!: string;
  @IsIn(['OWNER','ADMIN','SALES','COORDINATOR','OPERATIONS','TRAVEL','DISPATCH','FINANCE','SUPPORT','DRIVER']) role!: 'OWNER' | 'ADMIN' | 'SALES' | 'COORDINATOR' | 'OPERATIONS' | 'TRAVEL' | 'DISPATCH' | 'FINANCE' | 'SUPPORT' | 'DRIVER';
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(120, { each: true }) languages?: string[];
  @IsOptional() @IsBoolean() active?: boolean;
}
export class AgreementPartyDto {
  @IsIn(['PRACTITIONER','FACILITY']) partyKind!: 'PRACTITIONER' | 'FACILITY';
  @Matches(REF) partyId!: string;
}
export class AgreementDto {
  @IsIn(['PRACTITIONER','FACILITY','FACILITY_GROUP']) counterpartyKind!: 'PRACTITIONER' | 'FACILITY' | 'FACILITY_GROUP';
  @Matches(REF) counterpartyId!: string;
  @IsOptional() @IsBoolean() coversPractitionerServices?: boolean;
  @IsOptional() @IsBoolean() exclusive?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) @MaxLength(120, { each: true }) procedureIds?: string[];
  @IsOptional() @IsObject() priceTerms?: Record<string, unknown>;
  @IsOptional() @IsString() @MaxLength(500) settlementSchedule?: string;
  @IsOptional() @IsString() @MaxLength(2000) cancellationPolicy?: string;
  @IsISO8601() validFrom!: string;
  @IsOptional() @IsISO8601() validTo?: string;
  @IsOptional() @Matches(REF) agreementRef?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => AgreementPartyDto) parties?: AgreementPartyDto[];
}
export class ReasonDto {
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}
export class AgreementDecisionDto {
  @IsIn(['ACTIVE','REJECTED']) decision!: 'ACTIVE' | 'REJECTED';
}
export class PairDto {
  @Matches(REF) practitionerId!: string;
  @Matches(REF) facilityId!: string;
}
export class ComponentDto {
  @Matches(REF) componentId!: string;
  @IsIn(['PROCEDURE','DIAGNOSTICS','HOSPITAL_STAY','AIRPORT_RECEPTION','ACCOMMODATION','TRANSPORT','INTERPRETER','COMPANION','COORDINATOR','RECOVERY','RETURN_JOURNEY','POST_RETURN','OTHER']) kind!: 'PROCEDURE' | 'DIAGNOSTICS' | 'HOSPITAL_STAY' | 'AIRPORT_RECEPTION' | 'ACCOMMODATION' | 'TRANSPORT' | 'INTERPRETER' | 'COMPANION' | 'COORDINATOR' | 'RECOVERY' | 'RETURN_JOURNEY' | 'POST_RETURN' | 'OTHER';
  @IsString() @MaxLength(500) description!: string;
  @IsIn(['AGENCY','SUPPLIER','FACILITY','PRACTITIONER']) responsibleKind!: 'AGENCY' | 'SUPPLIER' | 'FACILITY' | 'PRACTITIONER';
  @IsOptional() @Matches(REF) responsibleRef?: string;
  @IsOptional() @Matches(REF) supplierRef?: string;
  @IsOptional() @IsIn(['AGENCY','FACILITY','PRACTITIONER']) contractingParty?: 'AGENCY' | 'FACILITY' | 'PRACTITIONER';
  @IsIn(['INCLUDED','OPTIONAL','EXCLUDED']) inclusion!: 'INCLUDED' | 'OPTIONAL' | 'EXCLUDED';
  @IsOptional() @IsInt() @Min(1) @Max(365) quantity?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2_000_000_000) unitPriceMinor?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2_000_000_000) taxMinor?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2_000_000_000) internalCostMinor?: number;
  @IsOptional() @IsString() @MaxLength(1000) cancellationTerms?: string;
  @IsOptional() @IsString() @MaxLength(1000) refundTerms?: string;
}
export class PackageDto {
  @Matches(/^[a-z0-9_]{3,64}$/) procedureId!: string;
  @IsOptional() @Matches(/^[A-Z]{2}$/) market?: string;
  @IsString() @MaxLength(200) titleEn!: string;
  @IsString() @MaxLength(200) titleAr!: string;
  @Matches(/^[A-Z]{3}$/) currency!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => PairDto) options?: PairDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => ComponentDto) components?: ComponentDto[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2_000_000_000) discountMinor?: number;
  @IsOptional() @IsISO8601() priceValidTo?: string;
  @IsOptional() @IsString() @MaxLength(2000) cancellationTerms?: string;
  @IsOptional() @IsString() @MaxLength(2000) refundTerms?: string;
  @IsOptional() @IsString() @MaxLength(60) accommodationCategory?: string;
  @IsOptional() @IsString() @MaxLength(60) transportCategory?: string;
}
export class PackageReviewDto {
  @IsIn(['PUBLISHED','DRAFT']) decision!: 'PUBLISHED' | 'DRAFT';
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
export class InquiryDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5) @Matches(REF, { each: true }) agencyIds!: string[];
  @Matches(/^[a-z0-9_]{3,64}$/) procedureId!: string;
  @IsOptional() @Matches(REF) packageId?: string;
  @IsOptional() @Matches(/^[A-Z]{2}$/) market?: string;
  @Matches(/^[A-Z]{2}$/) sourceCountry!: string;
  @IsOptional() @IsIn(['ar','en','fr','de','ru','it']) language?: 'ar' | 'en' | 'fr' | 'de' | 'ru' | 'it';
}
export class CoordinatorAssignDto {
  @Matches(REF) coordinatorSub!: string;
}
export class QuoteLineDto {
  @IsString() @MaxLength(500) description!: string;
  @IsIn(['PROCEDURE','DIAGNOSTICS','HOSPITAL_STAY','AIRPORT_RECEPTION','ACCOMMODATION','TRANSPORT','INTERPRETER','COMPANION','COORDINATOR','RECOVERY','RETURN_JOURNEY','POST_RETURN','OTHER']) kind!: 'PROCEDURE' | 'DIAGNOSTICS' | 'HOSPITAL_STAY' | 'AIRPORT_RECEPTION' | 'ACCOMMODATION' | 'TRANSPORT' | 'INTERPRETER' | 'COMPANION' | 'COORDINATOR' | 'RECOVERY' | 'RETURN_JOURNEY' | 'POST_RETURN' | 'OTHER';
  @IsIn(['AGENCY','SUPPLIER','FACILITY','PRACTITIONER']) responsibleKind!: 'AGENCY' | 'SUPPLIER' | 'FACILITY' | 'PRACTITIONER';
  @IsInt() @Min(1) @Max(365) quantity!: number;
  @Type(() => Number) @IsInt() @Min(0) @Max(2_000_000_000) unitPriceMinor!: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2_000_000_000) taxMinor?: number;
}
export class QuoteDto {
  @Matches(REF) practitionerId!: string;
  @Matches(REF) facilityId!: string;
  @Matches(/^[A-Z]{3}$/) currency!: string;
  @ArrayMinSize(1) @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => QuoteLineDto) lines!: QuoteLineDto[];
  @IsISO8601() validUntil!: string;
  @IsString() @MaxLength(2000) cancellationTerms!: string;
  @IsString() @MaxLength(2000) refundTerms!: string;
  @IsOptional() @IsString() @MaxLength(500) amendmentReason?: string;
}
export class LeadDto {
  @IsString() @MaxLength(120) name!: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsIn(['DIRECT','REFERRAL','WEBSITE','SOCIAL','PARTNER','OTHER']) source?: 'DIRECT' | 'REFERRAL' | 'WEBSITE' | 'SOCIAL' | 'PARTNER' | 'OTHER';
  @IsOptional() @IsString() @MaxLength(120) referralSource?: string;
  @IsOptional() @IsString() @MaxLength(10) language?: string;
  @IsOptional() @IsIn(['PHONE','WHATSAPP','EMAIL','SMS']) preferredChannel?: 'PHONE' | 'WHATSAPP' | 'EMAIL' | 'SMS';
}
export class LeadUpdateDto {
  @IsOptional() @IsIn(['NEW','CONTACTED','QUALIFIED','PROPOSAL','WON','LOST']) status?: 'NEW' | 'CONTACTED' | 'QUALIFIED' | 'PROPOSAL' | 'WON' | 'LOST';
  @IsOptional() @Matches(REF) coordinatorSub?: string;
  @IsOptional() @IsString() @MaxLength(300) lostReason?: string;
  @IsOptional() @IsIn(['UNQUALIFIED','QUALIFIED','DISQUALIFIED']) qualification?: 'UNQUALIFIED' | 'QUALIFIED' | 'DISQUALIFIED';
  @IsOptional() @IsIn(['PHONE','WHATSAPP','EMAIL','SMS']) preferredChannel?: 'PHONE' | 'WHATSAPP' | 'EMAIL' | 'SMS';
}
export class ActivityDto {
  @IsIn(['CALL','MESSAGE','MEETING','NOTE','TASK']) kind!: 'CALL' | 'MESSAGE' | 'MEETING' | 'NOTE' | 'TASK';
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
  @IsOptional() @IsISO8601() dueAt?: string;
}
export class SupplierDto {
  @IsIn(['HOTEL','TRANSPORT','INTERPRETER','RECOVERY','OTHER']) kind!: 'HOTEL' | 'TRANSPORT' | 'INTERPRETER' | 'RECOVERY' | 'OTHER';
  @IsString() @MaxLength(200) name!: string;
  @IsOptional() @IsString() @MaxLength(120) city?: string;
  @IsOptional() @IsString() @MaxLength(200) contact?: string;
}
export class ActiveDto {
  @IsBoolean() active!: boolean;
}
export class RateDto {
  @Matches(REF) key!: string;
  @IsString() @MaxLength(120) label!: string;
  @Type(() => Number) @IsInt() @Min(0) @Max(2_000_000_000) unitPriceMinor!: number;
  @Matches(/^[A-Z]{3}$/) currency!: string;
}
export class SupplierContractDto {
  @IsString() @MaxLength(1000) serviceScope!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => RateDto) rates?: RateDto[];
  @IsOptional() @IsString() @MaxLength(1000) availabilityRules?: string;
  @IsOptional() @IsString() @MaxLength(1000) paymentTerms?: string;
  @IsOptional() @IsString() @MaxLength(1000) cancellationTerms?: string;
  @IsOptional() @IsString() @MaxLength(1000) slaTerms?: string;
  @IsOptional() @IsString() @MaxLength(1000) liabilityTerms?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(120, { each: true }) documentRefs?: string[];
  @IsISO8601() validFrom!: string;
  @IsOptional() @IsISO8601() validTo?: string;
}
export class ContractStatusDto {
  @IsIn(['ACTIVE','SUSPENDED','TERMINATED']) status!: 'ACTIVE' | 'SUSPENDED' | 'TERMINATED';
}
export class TripDto {
  @IsString() @MaxLength(120) travellerName!: string;
  @IsOptional() @Matches(REF) leadId?: string;
  @IsOptional() @IsInt() @Min(0) @Max(10) companions?: number;
  @IsOptional() @IsString() @MaxLength(10) language?: string;
}
export class TripUpdateDto {
  @IsOptional() @IsIn(['PLANNING','CONFIRMED','IN_PROGRESS','COMPLETED','CLOSED','CANCELLED']) status?: 'PLANNING' | 'CONFIRMED' | 'IN_PROGRESS' | 'COMPLETED' | 'CLOSED' | 'CANCELLED';
  @IsOptional() @Matches(REF) coordinatorSub?: string;
  @IsOptional() @IsString() @MaxLength(2000) handoverNote?: string;
  @IsOptional() @IsInt() @Min(0) @Max(10) companions?: number;
}
export class ItineraryItemDto {
  @IsIn(['ARRIVAL','AIRPORT_RECEPTION','ACCOMMODATION','CONSULTATION','DIAGNOSTICS','ADMISSION','PROCEDURE','RECOVERY','FOLLOW_UP','RETURN_TRANSFER','DEPARTURE','TRANSFER','OTHER']) kind!: 'ARRIVAL' | 'AIRPORT_RECEPTION' | 'ACCOMMODATION' | 'CONSULTATION' | 'DIAGNOSTICS' | 'ADMISSION' | 'PROCEDURE' | 'RECOVERY' | 'FOLLOW_UP' | 'RETURN_TRANSFER' | 'DEPARTURE' | 'TRANSFER' | 'OTHER';
  @IsString() @MaxLength(200) title!: string;
  @IsIn(['AGENCY','SUPPLIER','FACILITY','PRACTITIONER']) responsibleKind!: 'AGENCY' | 'SUPPLIER' | 'FACILITY' | 'PRACTITIONER';
  @IsOptional() @Matches(REF) responsibleRef?: string;
  @IsISO8601() startsAt!: string;
  @IsOptional() @IsISO8601() endsAt?: string;
  @IsOptional() @IsString() @MaxLength(200) location?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @Matches(REF, { each: true }) dependsOn?: string[];
  @IsOptional() @IsString() @MaxLength(1000) instructions?: string;
}
export class ItineraryChangeDto {
  @IsOptional() @IsIn(['PLANNED','REQUESTED','CONFIRMED','IN_PROGRESS','DONE','DELAYED','MISSED','CANCELLED','SUBSTITUTED']) status?: 'PLANNED' | 'REQUESTED' | 'CONFIRMED' | 'IN_PROGRESS' | 'DONE' | 'DELAYED' | 'MISSED' | 'CANCELLED' | 'SUBSTITUTED';
  @IsOptional() @IsISO8601() startsAt?: string;
  @IsOptional() @IsISO8601() endsAt?: string;
  @IsOptional() @IsString() @MaxLength(200) location?: string;
  @IsOptional() @IsString() @MaxLength(120) confirmationRef?: string;
  @IsOptional() @IsString() @MaxLength(1000) instructions?: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
export class AccommodationDto {
  @Matches(REF) supplierId!: string;
  @IsString() @MaxLength(120) roomCategory!: string;
  @IsISO8601() checkIn!: string;
  @IsISO8601() checkOut!: string;
  @IsOptional() @IsInt() @Min(0) @Max(10) companionRooms?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2_000_000_000) rateMinor?: number;
  @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
}
export class AccommodationChangeDto {
  @IsOptional() @IsISO8601() invoiceDueAt?: string;
  @IsOptional() @IsISO8601() invoicePaidAt?: string;
  @IsOptional() @IsIn(['CONFIRMED','CHECKED_IN','CHECKED_OUT','CANCELLED']) status?: 'CONFIRMED' | 'CHECKED_IN' | 'CHECKED_OUT' | 'CANCELLED';
  @IsOptional() @IsString() @MaxLength(120) bookingRef?: string;
  @IsOptional() @IsISO8601() checkOut?: string;
  @IsOptional() @IsString() @MaxLength(120) invoiceRef?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2_000_000_000) invoiceMinor?: number;
}
export class VehicleDto {
  @IsString() @MaxLength(30) plate!: string;
  @IsString() @MaxLength(60) category!: string;
  @IsInt() @Min(1) @Max(60) capacity!: number;
  @IsOptional() @IsISO8601() documentsValidTo?: string;
  @IsOptional() @IsISO8601() maintenanceDueAt?: string;
}
export class VehicleUpdateDto {
  @IsOptional() @IsIn(['AVAILABLE','MAINTENANCE','OUT_OF_SERVICE']) status?: 'AVAILABLE' | 'MAINTENANCE' | 'OUT_OF_SERVICE';
  @IsOptional() @IsISO8601() documentsValidTo?: string;
  @IsOptional() @IsISO8601() maintenanceDueAt?: string;
}
export class DriverDto {
  @IsString() @MaxLength(120) name!: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @Matches(REF) sub?: string;
  @IsOptional() @IsISO8601() licenceValidTo?: string;
}
export class DispatchDto {
  @IsIn(['AIRPORT_PICKUP','AIRPORT_DROPOFF','HOSPITAL_TRANSFER','HOTEL_TRANSFER','OTHER']) kind!: 'AIRPORT_PICKUP' | 'AIRPORT_DROPOFF' | 'HOSPITAL_TRANSFER' | 'HOTEL_TRANSFER' | 'OTHER';
  @IsString() @MaxLength(200) pickup!: string;
  @IsString() @MaxLength(200) dropoff!: string;
  @IsISO8601() startsAt!: string;
  @IsISO8601() endsAt!: string;
  @IsOptional() @IsInt() @Min(1) @Max(60) passengers?: number;
  @IsOptional() @Matches(REF) vehicleId?: string;
  @IsOptional() @Matches(REF) driverId?: string;
  @IsOptional() @Matches(REF) supplierId?: string;
  @IsOptional() @IsString() @MaxLength(30) flightRef?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}
export class DispatchChangeDto {
  @IsOptional() @IsIn(['PLANNED','EN_ROUTE','ON_BOARD','COMPLETED','CANCELLED']) status?: 'PLANNED' | 'EN_ROUTE' | 'ON_BOARD' | 'COMPLETED' | 'CANCELLED';
  @IsOptional() @IsISO8601() startsAt?: string;
  @IsOptional() @IsISO8601() endsAt?: string;
  @IsOptional() @Matches(REF) vehicleId?: string;
  @IsOptional() @Matches(REF) driverId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2_000_000_000) expenseMinor?: number;
  @IsOptional() @IsString() @MaxLength(1000) incident?: string;
}
export class DriverUpdateDto {
  @IsOptional() @IsIn(['EN_ROUTE','ON_BOARD','COMPLETED']) status?: 'EN_ROUTE' | 'ON_BOARD' | 'COMPLETED';
  @IsOptional() @IsString() @MaxLength(1000) incident?: string;
}
export class DirectBookingDto {
  @Matches(REF) practitionerId!: string;
  @Matches(REF) facilityId!: string;
  @Matches(/^[a-z0-9_]{3,64}$/) procedureId!: string;
  @Matches(/^[A-Z]{2}$/) market!: string;
  @IsOptional() @IsIn(['ar','en']) preferredLanguage?: 'ar' | 'en';
}
export class BookingDecisionDto {
  @IsIn(['ACCEPTED','DECLINED']) decision!: 'ACCEPTED' | 'DECLINED';
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
export class OfferDto {
  @Matches(REF) practitionerId!: string;
  @Matches(/^[a-z0-9_]{3,64}$/) procedureId!: string;
  @Matches(/^[A-Z]{2}$/) market!: string;
  @Matches(/^[A-Z]{3}$/) currency!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2_000_000_000) priceFromMinor?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2_000_000_000) priceToMinor?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(120, { each: true }) includes?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(120, { each: true }) excludes?: string[];
  @IsOptional() @IsISO8601() priceValidTo?: string;
  @IsOptional() @IsBoolean() withdraw?: boolean;
}
export class ShiftDto {
  @Matches(REF) sub!: string;
  @IsISO8601() startsAt!: string;
  @IsISO8601() endsAt!: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}
export class SupplierBlockDto {
  @IsISO8601() startsAt!: string;
  @IsISO8601() endsAt!: string;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}
export class DocumentShareDto {
  @Matches(REF) recordId!: string;
  @IsBoolean() consent!: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(180) days?: number;
}
export class PortalDto {
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/) @MinLength(3) @MaxLength(60) slug!: string;
  @IsBoolean() published!: boolean;
  @IsOptional() @IsString() @MaxLength(160) headlineEn?: string;
  @IsOptional() @IsString() @MaxLength(160) headlineAr?: string;
  @IsOptional() @IsString() @MaxLength(2000) aboutEn?: string;
  @IsOptional() @IsString() @MaxLength(2000) aboutAr?: string;
  @IsOptional() @Matches(/^#[0-9a-fA-F]{6}$/) accent?: string;
}
export class ApiKeyDto {
  @IsString() @MinLength(2) @MaxLength(80) name!: string;
  @IsArray() @ArrayMinSize(1) @IsIn(['leads:write','trips:read','packages:read'], { each: true }) scopes!: string[];
  @IsOptional() @IsInt() @Min(1) @Max(365) days?: number;
}
export class ApiLeadDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsEmail() email?: string;
}

export class CoordinationDto {
  @IsIn(['CLINIC', 'NURSE', 'LAB', 'RADIOLOGY', 'PHARMACY', 'DENTAL']) product!: string;
  @Matches(REF) providerOrgRef!: string;
  @IsIn(['CONSULTATION', 'LAB_TEST', 'IMAGING', 'MEDICINE_FULFILMENT', 'NURSING_VISIT', 'DENTAL_VISIT']) service!: string;
  @IsOptional() @IsISO8601() preferredAt?: string;
}
export class CoordinationConsentDto {
  @IsBoolean() agree!: boolean;
}
export class CoordinationResponseDto {
  @IsIn(['ACCEPTED', 'DECLINED', 'COMPLETED']) status!: string;
  @IsOptional() @IsISO8601() scheduledAt?: string;
}
export class AgencyEntitlementDto {
  @IsBoolean() active!: boolean;
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}
