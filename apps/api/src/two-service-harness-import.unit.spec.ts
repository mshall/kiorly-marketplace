import fs from 'node:fs';

/**
 * The two-service harness helper (apps/api/test/two-service.ts) is imported by the shared integration harness in EVERY CI job. It must not read the generated split schemas
 * (apps/api/prisma/split/*, produced by `node scripts/data-split.mjs schemas`, which only the two-service job runs) when it is imported: regression of 6fea4b69 (ENOENT in api,
 * api-integration 1-4, security and SEO jobs).
 */
describe('two-service harness helper, normal (single-process) mode', () => {
  it('imports without touching the generated split schemas and is inert', () => {
    const real = fs.readFileSync;
    const seen: string[] = [];
    const spy = jest.spyOn(fs, 'readFileSync').mockImplementation(((p: unknown, ...rest: unknown[]) => {
      if (String(p).includes('prisma/split')) { seen.push(String(p)); throw Object.assign(new Error(`ENOENT: ${String(p)}`), { code: 'ENOENT' }); }
      return (real as (...a: unknown[]) => unknown)(p, ...rest);
    }) as typeof fs.readFileSync);
    try {
      let mod: typeof import('../test/two-service') | undefined;
      jest.isolateModules(() => { mod = require('../test/two-service'); });
      expect(mod!.twoServiceMode()).toBe(false);
      expect(seen).toEqual([]);
    } finally { spy.mockRestore(); }
  });
});
