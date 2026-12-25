import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';

/**
 * Test helper: the openapi component schemas and fixtures of the contracts package the provider consumes (analytics.event.v1 and reviews.public-summary.v1 shipped in 2.2.0 and 2.3.0).
 * They are read straight out of the digest-pinned tarball the mobile app already vendors (libs.lock.json "vendored"), never copied. The API itself stays on contracts 2.0.0 until the platform
 * gate catalogue defines every launch gate of the newer flag catalogue (see the W399 knowledge note).
 */
const CONTRACTS_TGZ = resolve(__dirname, '..', '..', '..', 'mobile', 'vendor', 'kiorly-contracts-2.15.0.tgz');
export const json = (rel: string) => JSON.parse(execFileSync('tar', ['-xzOf', CONTRACTS_TGZ, `package/${rel}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
export const fixture = (dir: string, name: string): any => json(`fixtures/${dir}/${name}.json`);
export function schemaOf(openapiFile: string, component: string) {
  const doc = json(`openapi/${openapiFile}`);
  const ajv = new Ajv2020({ strict: false, allErrors: true }); addFormats(ajv);
  ajv.addSchema({ $id: 'c', components: doc.components });
  return (value: unknown) => { const v = ajv.getSchema(`c#/components/schemas/${component}`)!; const ok = v(value); return { ok, errors: ok ? [] : (v.errors ?? []).map((e) => `${e.instancePath} ${e.message}`) }; };
}

/** The contract's `analytics.event.recorded.v1` event schema (data object only) as a validator, plus the raw schema for closed-set comparisons (W418). */
export function eventDataSchema(file: string) {
  const ev = json(`events/${file}`); const data = ev.properties.data;
  const ajv = new Ajv2020({ strict: false, allErrors: true }); addFormats(ajv);
  const v = ajv.compile(data);
  return { raw: data as { properties: Record<string, { enum?: string[]; pattern?: string }>; required: string[]; additionalProperties: boolean }, validate: (value: unknown) => { const ok = v(value) as boolean; return { ok, errors: ok ? [] : (v.errors ?? []).map((e) => `${e.instancePath} ${e.message}`) }; } };
}
