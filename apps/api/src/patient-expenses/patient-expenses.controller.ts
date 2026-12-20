import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '@kiorly/platform/common/auth';
import { forbidden } from '@kiorly/platform/common/errors';
import { expensesOn, EXPENSES_VAR } from './patient-expenses-flags';
import { PatientExpensesService, type CreateInput } from './patient-expenses.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
type Res_ = { setHeader(k: string, v: string): void };
const on = () => { if (!expensesOn()) throw forbidden('FEATURE_DISABLED', 'Private expenses are not enabled in this environment', { key: EXPENSES_VAR }); };

/** V7-E: the patient's private manual expense ledger. Every route is the caller's own data; a foreign id answers the same 404 as an unknown one. */
@ApiTags('patient-expenses')
@Controller('me/expenses')
export class PatientExpensesController {
  constructor(private readonly svc: PatientExpensesService) {}

  @ApiOkResponse(OBJ) @Get('policy') @ApiOperation({ summary: 'Currencies, conversion policy, definitions and what these records are separate from' })
  policy() { on(); return this.svc.policy(); }

  @ApiOkResponse(OBJ) @Get() @ApiOperation({ summary: 'Own private entries (filters: year, month, dependantId, kind, state)' })
  list(@CurrentUser() u: AuthUser, @Query() q: { year?: string; month?: string; dependantId?: string; kind?: string; state?: string }) { on(); return this.svc.list(u.sub, q); }

  @ApiOkResponse(OBJ) @Post() @ApiOperation({ summary: 'Add a private expense (or, with advanced on, a reimbursement, refund, insurance contribution or outstanding amount); possible duplicates are held out of totals for review' })
  create(@CurrentUser() u: AuthUser, @Body() b: CreateInput) { on(); return this.svc.create(u.sub, b); }

  @ApiOkResponse(OBJ) @Get('summary') @ApiOperation({ summary: 'Monthly or yearly summary per currency, with an accessible sentence (advanced)' })
  summary(@CurrentUser() u: AuthUser, @Query() q: { year?: string; month?: string; dependantId?: string; lang?: string }) { on(); return this.svc.summary(u.sub, q); }

  @ApiOkResponse(OBJ) @Get('family') @ApiOperation({ summary: 'Yearly breakdown per person the caller is guardian of (advanced)' })
  family(@CurrentUser() u: AuthUser, @Query() q: { year?: string; lang?: string }) { on(); return this.svc.family(u.sub, q); }

  @ApiOkResponse(OBJ) @Get('overview') @ApiOperation({ summary: 'Private ledger beside settled Kiorly payments; never combined (advanced)' })
  overview(@CurrentUser() u: AuthUser, @Query() q: { year?: string }) { on(); return this.svc.overview(u.sub, q); }

  @ApiOkResponse({ description: 'CSV, UTF-8 with BOM, localized headers (ar/en/fr/es), formula-safe', schema: { type: 'string' } }) @Get('export.csv') @ApiOperation({ summary: 'Accessible export of own entries (advanced)' })
  async exportCsv(@CurrentUser() u: AuthUser, @Query() q: { year?: string; lang?: string }, @Res({ passthrough: true }) res: Res_) {
    on(); const r = await this.svc.exportCsv(u.sub, q);
    res.setHeader('content-type', 'text/csv; charset=utf-8'); res.setHeader('content-disposition', `attachment; filename="${r.filename}"`); res.setHeader('cache-control', 'private, no-store');
    return r.csv;
  }

  @ApiOkResponse(OBJ) @Post('installments') @ApiOperation({ summary: 'Create an instalment plan: every instalment is outstanding and never counts as paid until marked paid (advanced)' })
  installments(@CurrentUser() u: AuthUser, @Body() b: CreateInput & { count?: number; firstDueOn?: string }) { on(); return this.svc.createInstalments(u.sub, b); }

  @ApiOkResponse(OBJ) @Get(':id') @ApiOperation({ summary: 'One own entry' })
  get(@CurrentUser() u: AuthUser, @Param('id') id: string) { on(); return this.svc.get(u.sub, id); }

  @ApiOkResponse(OBJ) @Patch(':id') @ApiOperation({ summary: 'Edit category, provider, note, amount or date' })
  update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Partial<CreateInput>) { on(); return this.svc.update(u.sub, id, b); }

  @ApiOkResponse(OBJ) @Delete(':id') @ApiOperation({ summary: 'Delete an own entry and its receipt' })
  remove(@CurrentUser() u: AuthUser, @Param('id') id: string) { on(); return this.svc.remove(u.sub, id); }

  @ApiOkResponse(OBJ) @Put(':id/receipt') @ApiOperation({ summary: 'Attach an optional receipt (PDF, JPEG or PNG, up to 5 MB, base64); identical bytes on another entry raise a duplicate review' })
  putReceipt(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { mimeType?: string; contentBase64?: string }) { on(); return this.svc.putReceipt(u.sub, id, b); }

  @ApiOkResponse({ description: 'The receipt bytes (private, no-store)', schema: { type: 'string', format: 'binary' } }) @Get(':id/receipt') @ApiOperation({ summary: 'Download the receipt' })
  async getReceipt(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res({ passthrough: true }) res: Res_) {
    on(); const r = await this.svc.getReceipt(u.sub, id);
    res.setHeader('content-type', r.mime); res.setHeader('cache-control', 'private, no-store'); res.setHeader('x-content-type-options', 'nosniff'); res.setHeader('content-disposition', 'attachment; filename="receipt"');
    return new StreamableFile(r.bytes);
  }

  @ApiOkResponse(OBJ) @Post(':id/duplicate-review') @HttpCode(200) @ApiOperation({ summary: 'KEEP_BOTH (distinct payment, now counted) or REMOVE_THIS' })
  review(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { action?: string }) { on(); return this.svc.resolveDuplicate(u.sub, id, String(b?.action ?? '')); }

  @ApiOkResponse(OBJ) @Post(':id/mark-paid') @HttpCode(200) @ApiOperation({ summary: 'Mark an outstanding instalment paid (advanced)' })
  markPaid(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { paidOn?: string }) { on(); return this.svc.markPaid(u.sub, id, b ?? {}); }
}
