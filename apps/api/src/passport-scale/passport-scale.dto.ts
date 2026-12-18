import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { ACTIONS, AUDIENCES, STATES } from './launch-core';

export class PsScopeDto {
  @IsString() @MaxLength(2) country!: string;
  @IsOptional() @IsString() @MaxLength(64) governorate?: string;
  @IsOptional() @IsString() @MaxLength(64) city?: string;
  @IsOptional() @IsString() @MaxLength(64) area?: string;
  @IsOptional() @IsString() @MaxLength(64) specialty?: string;
  @IsOptional() @IsString() @MaxLength(64) providerType?: string;
  @IsOptional() @IsString() @MaxLength(64) service?: string;
}
export class ScopeBody { @ValidateNested() @Type(() => PsScopeDto) scope!: PsScopeDto; @IsOptional() @IsBoolean() synthetic?: boolean; @IsOptional() @IsString() @MaxLength(120) label?: string }
export class PsProposeBody { @ValidateNested() @Type(() => PsScopeDto) scope!: PsScopeDto; @IsIn(STATES as unknown as string[]) toState!: string; @IsString() @MaxLength(500) reason!: string; @IsOptional() @IsString() effectiveAt?: string; @IsOptional() @IsIn(['TRANSITION', 'RESUME', 'KILL_RELEASE']) kind?: string }
export class DryRunBody { @ValidateNested() @Type(() => PsScopeDto) scope!: PsScopeDto; @IsIn(STATES as unknown as string[]) toState!: string; @IsOptional() @IsIn(['TRANSITION', 'RESUME', 'KILL_RELEASE']) kind?: string }
export class PsDecideBody { @IsIn(['APPROVE', 'REJECT']) decision!: 'APPROVE' | 'REJECT'; @IsOptional() @IsString() @MaxLength(300) note?: string }
export class PsReasonBody { @IsString() @MaxLength(500) reason!: string }
export class PsEvidenceBody { @ValidateNested() @Type(() => PsScopeDto) scope!: PsScopeDto; @IsString() metricId!: string; @IsNumber() value!: number; @IsInt() @Min(0) sample!: number; @IsOptional() @IsString() observedAt?: string; @IsString() @MaxLength(120) source!: string; @IsOptional() @IsBoolean() synthetic?: boolean }
export class EvaluateBody { @ValidateNested() @Type(() => PsScopeDto) scope!: PsScopeDto; @IsOptional() @IsBoolean() persist?: boolean }
export class ScenarioBody { @ValidateNested() @Type(() => PsScopeDto) scope!: PsScopeDto; @IsObject() overrides!: Record<string, { value: number; sample?: number }> }
export class GateQuery { @IsString() country!: string; @IsOptional() @IsString() governorate?: string; @IsOptional() @IsString() city?: string; @IsOptional() @IsString() area?: string; @IsOptional() @IsString() specialty?: string; @IsOptional() @IsString() providerType?: string; @IsOptional() @IsString() service?: string; @IsOptional() @IsIn(ACTIONS as unknown as string[]) action?: string; @IsOptional() @IsIn(AUDIENCES as unknown as string[]) audience?: string }
export class SnapshotBody { @IsString() providerId!: string; @IsOptional() @IsString() resourceKey?: string; @IsInt() @Min(0) @Max(100000) uniqueSlots!: number; @IsOptional() @IsNumber() waitHours?: number; @IsOptional() @IsBoolean() availabilityConfirmed?: boolean; @IsOptional() @IsString() integration?: string; @IsOptional() @IsString() service?: string; @IsOptional() @IsInt() priceMinMinor?: number; @IsOptional() @IsInt() priceMaxMinor?: number; @IsOptional() @IsString() observedAt?: string }
export class CampaignBody { @IsString() @MaxLength(120) name!: string; @IsString() @MaxLength(2) market!: string; @IsOptional() @IsArray() cities?: string[]; @IsOptional() @IsArray() areas?: string[]; @IsOptional() @IsArray() interests?: string[]; @IsString() channel!: string; @IsOptional() @IsString() language?: string; @IsOptional() @IsInt() @Min(1) cap?: number; @IsOptional() @IsString() scheduledFor?: string; @IsOptional() @IsString() purpose?: string }
export class EventsBody { @IsArray() @IsObject({ each: true }) events!: Record<string, unknown>[] }
export class CostBody { @IsString() category!: string; @IsInt() @Min(0) amountMinor!: number; @IsOptional() @IsString() occurredAt?: string; @IsOptional() @IsString() channel?: string; @IsOptional() @IsBoolean() synthetic?: boolean }
export class ModelBody { @IsOptional() @IsObject() params?: Record<string, number> }
export class SaveScenarioBody { @IsString() @MaxLength(80) name!: string; @IsObject() params!: Record<string, number> }
export class OptOutBody { @IsArray() subjects!: { kind: string; id: string }[] }
