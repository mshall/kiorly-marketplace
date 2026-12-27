// Shared Prisma delegate-access finder for the boundary scanners (module-dependency-map.mjs `scan`, data-split-lib.mjs `collectAccess`). W783 (AH-C2 R2).
// Static and text based, a LOWER BOUND. It recognises four forms of reaching a model through its delegate:
//   direct    prisma.model.op / this.prisma.model.op / tx. / db. / client. / trx.                      (the original form, unchanged)
//   alias     const p = this.prisma; p.model.op      const t = tx as Tx; t.model.op      chains of the two
//   txparam   $transaction(async (t) => t.model.op)  and parameters typed Prisma.TransactionClient / PrismaService / PrismaClient
//   value     this.prisma.model passed or stored without an operation (for example `reads.provide('X', this.prisma.x)`): the operation is UNKNOWN
// Not seen (still): a delegate looked up by a computed key (`prisma[name]`), a client passed to a helper that is declared in another file, raw SQL naming a table.
export const BASES = ['prisma', 'tx', 'db', 'client', 'trx'];
const ID = '[A-Za-z_$][\\w$]*';
const escapeId = (s) => s.replace(/\$/g, '\\$');

/** Names that hold a Prisma client or transaction client inside one file (the bases are always included). */
export function clientNames(text) {
  const names = new Set(BASES);
  const add = (n) => { if (n && !names.has(n)) { names.add(n); return true; } return false; };
  // transaction callback parameter
  for (const m of text.matchAll(new RegExp(`\\$transaction\\(\\s*(?:async\\s*)?(?:\\(\\s*(${ID})[^)]*\\)|(${ID}))\\s*=>`, 'g'))) add(m[1] ?? m[2]);
  // parameter typed as a client
  for (const m of text.matchAll(new RegExp(`\\b(${ID})\\s*\\??:\\s*(?:Prisma\\.TransactionClient|Prisma\\.\\w*Client|PrismaService|PrismaClient)\\b`, 'g'))) add(m[1]);
  // assignments, repeated until no new alias appears (const p = this.prisma; const q = p;)
  for (let grow = true; grow;) {
    grow = false;
    const src = [...names].map(escapeId).join('|');
    for (const m of text.matchAll(new RegExp(`\\b(?:const|let|var)\\s+(${ID})\\s*(?::[^=;\\n]+)?=\\s*(?:this\\.)?(?:${src})\\s*(?:as\\b[^;\\n]*)?(?:;|\\n|$)`, 'g'))) grow = add(m[1]) || grow;
  }
  return names;
}

/**
 * Every delegate reference in `text`. delegateOf: Map(delegateName -> Model). ops: a regex source of the delegate operations.
 * Returns [{ model, op, form }] (op is null for the value form). One entry per occurrence.
 */
export function delegateRefs(text, delegateOf, ops) {
  const out = [];
  const names = clientNames(text);
  const bases = new Set(BASES);
  const aliases = [...names].filter((n) => !bases.has(n));
  // the original, permissive form for the bases (a `\b` prefix also matches `this.prisma` and `foo.prisma`)
  for (const m of text.matchAll(new RegExp(`\\b(?:${BASES.join('|')})\\.(\\w+)\\.(${ops})\\b`, 'g'))) {
    const model = delegateOf.get(m[1]); if (model) out.push({ model, op: m[2], form: 'direct' });
  }
  if (aliases.length) {
    const a = aliases.map(escapeId).join('|');
    // an alias is a plain local: not a member of something else (`x.p.model`), `this.p` is allowed
    for (const m of text.matchAll(new RegExp(`(?:(?<![\\w$.])|(?<=\\bthis\\.))(?:${a})\\.(\\w+)\\.(${ops})\\b`, 'g'))) {
      const model = delegateOf.get(m[1]); if (model) out.push({ model, op: m[2], form: 'alias' });
    }
  }
  // value form: the delegate is read from a client and is NOT followed by an operation
  const all = [...names].map(escapeId).join('|');
  for (const m of text.matchAll(new RegExp(`(?:(?<![\\w$.])|(?<=\\bthis\\.)|(?<=\\.))(?:${all})\\.(\\w+)\\b(?!\\s*\\.\\s*(?:${ops})\\b)`, 'g'))) {
    const model = delegateOf.get(m[1]); if (!model) continue;
    const before = text.slice(Math.max(0, m.index - 1), m.index);
    // `foo.p.model` with an alias p of another object: only the bases may follow a dot
    if (before === '.' && !BASES.some((b) => m[0].startsWith(b + '.'))) continue;
    out.push({ model, op: null, form: 'value' });
  }
  return out;
}
