import { INestApplication, ValidationPipe } from '@nestjs/common';
import { StrictOpsValidationPipe, strictDtoMiddleware } from '@kiorly/platform/common/strict-dto';
import { RejectNulBytesPipe } from '@kiorly/platform/common/reject-nul-bytes.pipe';
import { leadsPublicCors, SANDBOX_CORS_METHODS } from './leads/leads-public';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { INTAKE_MAX_BODY_BYTES } from '@kiorly/contracts';
import { json as expressJson } from 'express';
import { AllExceptionsFilter } from '@kiorly/platform/common/errors';
import { correlationMiddleware } from '@kiorly/platform/observability/observability-public';

export const API_PREFIX = 'api/v1';
/** Public growth and widget endpoints take small JSON only (events, touches, consent, referral, assignments): 32 KiB, enforced while streaming (also without Content-Length). Vault uploads keep the global 8 MB. */
export const GROWTH_PUBLIC_BODY_LIMIT_BYTES = 32 * 1024;
export const LEADS_PUBLIC_BODY_LIMIT_BYTES = 16 * 1024;
export const GROWTH_PUBLIC_BODY_PREFIXES: readonly string[] = [`/${API_PREFIX}/growth/v1`, `/${API_PREFIX}/widget/v1`];

export function setupApp(app: INestApplication) {
  // G01 S14 R023 (W438): request correlation (x-request-id echoed, W3C traceparent kept, forwarded on every signed service-port call). The module existed but no service installed it; it must run before any other middleware.
  app.use(correlationMiddleware());
  // GRW-P1-H: well-known app-link files and the mobile web fallback pages live at the host root (they must be served without a path prefix)
  app.setGlobalPrefix(API_PREFIX, { exclude: ['.well-known/apple-app-site-association', '.well-known/assetlinks.json', '.well-known/security.txt', 'r/:code', 'q/:code', 'a/:id', 'appointment/:id'] });
  // public partner intake: refuse oversized bodies BEFORE they are parsed (the global JSON limit is 8 MB for vault uploads)
  (app as unknown as { use?: (p: string, f: (req: any, res: any, next: () => void) => void) => void }).use?.(`/${API_PREFIX}/partners/v1/connection-requests`, (req, res, next) => {
    const len = Number(req.headers?.['content-length'] ?? 0);
    if (req.method === 'POST' && len > INTAKE_MAX_BODY_BYTES) { res.status(413).json({ code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' }); return; }
    next();
  });
  // GRW-P3 hardening: a small JSON bound for the public growth endpoints, parsed BEFORE the global 8 MB parser (which then skips the already-parsed body); rawBody is kept for the HMAC and size checks
  const use = (app as unknown as { use?: (p: string, ...f: unknown[]) => void }).use;
  for (const prefix of GROWTH_PUBLIC_BODY_PREFIXES) {
    use?.call(app, prefix,
      expressJson({ limit: GROWTH_PUBLIC_BODY_LIMIT_BYTES, verify: (req: any, _res: unknown, buf: Buffer) => { req.rawBody = buf; } }),
      (err: any, _req: unknown, res: any, next: (e?: unknown) => void) => {
        if (err?.type === 'entity.too.large') { res.status(413).json({ code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' }); return; }
        next(err);
      });
  }
  // public join requests (Kiorly site): its own CORS rule (site origin from LEADS_PUBLIC_ORIGINS), then 16 KiB JSON, parsed BEFORE the global 8 MB parser; oversize is a 413 whether or not Content-Length is declared
  // public plans (Kiorly site, read-only GET): its own CORS rule, same site origin
  use?.call(app, `/${API_PREFIX}/public/leads`, leadsPublicCors());
  use?.call(app, `/${API_PREFIX}/public/sandbox`, leadsPublicCors(process.env, SANDBOX_CORS_METHODS)); // PUT and DELETE too: the /try/ client updates and discards its sandbox // same site origin as join requests
  use?.call(app, `/${API_PREFIX}/public/sandbox`, expressJson({ limit: 4096 }));
  use?.call(app, `/${API_PREFIX}/public/leads`,
    expressJson({ limit: LEADS_PUBLIC_BODY_LIMIT_BYTES, verify: (req: any, _res: unknown, buf: Buffer) => { req.rawBody = buf; } }),
    (err: any, _req: unknown, res: any, next: (e?: unknown) => void) => {
      if (err?.type === 'entity.too.large') { res.status(413).json({ code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' }); return; }
      next(err);
    });
  // vault uploads are JSON/base64 (<= VAULT_MAX_BYTES 5 MB => ~6.7 MB); rawBody (webhook HMAC) is preserved by Nest's parser options
  (app as unknown as { useBodyParser?: (t: string, o: object) => void }).useBodyParser?.('json', { limit: '8mb' });
  // MSG-REAL: Amazon SNS posts its notifications (SES bounces, complaints, subscription confirmations) as Content-Type text/plain; the raw body is needed for the credential / signature check
  (app as unknown as { useBodyParser?: (t: string, o: object) => void }).useBodyParser?.('text', { type: 'text/plain', limit: '1mb' });
  // org-onboarding quarantine uploads: raw bytes (SQL dumps up to 50 MB, scanned and size-checked per kind in the service)
  (app as unknown as { useBodyParser?: (t: string, o: object) => void }).useBodyParser?.('raw', { type: 'application/octet-stream', limit: '52mb' });
  app.use(strictDtoMiddleware);
  app.useGlobalPipes(new RejectNulBytesPipe(), new StrictOpsValidationPipe());
  app.useGlobalFilters(new AllExceptionsFilter());
  return app;
}

/**
 * Query parameters that are genuinely mandatory. `@Query('x') x?: string` carries no optionality metadata, so without this
 * Nest swagger marks EVERY inline query param required:true (which broke generated clients). Anything not listed is optional.
 */
export const REQUIRED_QUERY_PARAMS: Record<string, string[]> = {
  'get /api/v1/rx/verify': ['t'],
  'get /api/v1/control/v1/flags/snapshot': ['product'],
  'get /api/v1/dev/channels/whatsapp/conversation': ['phone'],
  'get /api/v1/providers/{id}/slots': ['typeId'],
  'get /api/v1/lab/slots': ['labId'],
};

export function buildOpenApi(app: INestApplication) {
  const cfgDoc = new DocumentBuilder()
    .setTitle('Kiorly API').setDescription('Kiorly marketplace API. Identity: Kiorly Passport (OIDC). Errors: { code, message, ...extra }. Flag OFF => 403 FEATURE_DISABLED {key, scope}.')
    .setVersion('1.0.0').addBearerAuth().build();
  const doc = SwaggerModule.createDocument(app, cfgDoc);
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(item as Record<string, any>)) {
      const required = REQUIRED_QUERY_PARAMS[`${method} ${path}`] ?? [];
      for (const prm of op?.parameters ?? []) if (prm.in === 'query') prm.required = required.includes(prm.name);
    }
  }
  // Service infrastructure routes (and platform routes without their own @ApiOkResponse metadata) come from the platform package without response
  // metadata; their 2xx body is documented here. If the operation already declares a 2xx status (e.g. POST /me/export/deliver is @HttpCode(200)),
  // fill THAT status with the documented content instead of adding a second (201) response; routes without any 2xx keep the default 201/200.
  const INFRA_OK: Record<string, string> = {
    'get /api/v1/health/service': 'This service role, its zone modules and the peer note',
    'post /api/v1/internal/ports/{port}/{op}': 'The signed port reply { ok, result } (or the port error)',
    'post /api/v1/me/export/deliver': 'Owner DSAR export payload delivered to the current session after session + ticket verification (a scrubbed JSON object whose keys come from the owner export builders; audited; legal completeness stays PENDING_PROFESSIONAL_VALIDATION). BC follow-up: add @ApiOkResponse on PatientController.deliverExport.',
  };
  for (const [path, item] of Object.entries(doc.paths)) for (const [method, op] of Object.entries(item as Record<string, any>)) {
    const d = INFRA_OK[`${method} ${path}`];
    if (!d) continue;
    const responses = (op.responses ??= {});
    const existing = Object.keys(responses).find((c) => c.startsWith('2'));
    if (existing) {
      if (!responses[existing].content) responses[existing] = { ...responses[existing], description: responses[existing].description || d, content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } };
    } else {
      responses[method === 'post' ? '201' : '200'] = { description: d, content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } };
    }
  }
  return doc;
}
