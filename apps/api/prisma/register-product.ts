/**
 * Operator script: create the ProductRegistration row for one product (see src/control-plane/product-registration.ts).
 *   KX_PRODUCT=kiorly-clinic KX_PRODUCT_KEY_ID=... KX_PRODUCT_SECRET=... [KX_WEBHOOK_URL=https://...] node dist-seed/prisma/register-product.js
 * Values come from the environment only (read them from the secret store inside the same shell; never type or print them). Prints the product and the outcome only.
 */
import 'reflect-metadata';
import { createPrismaClient } from '@kiorly/platform/prisma/client-factory';
import { registerProduct } from '@kiorly/platform/control-plane/product-registration';

async function main() {
  const e = process.env;
  const prisma = createPrismaClient();
  try {
    const outcome = await registerProduct(prisma as never, { product: e.KX_PRODUCT ?? '', keyId: e.KX_PRODUCT_KEY_ID ?? '', secret: e.KX_PRODUCT_SECRET ?? '', webhookUrl: e.KX_WEBHOOK_URL || null, webhookSecret: e.KX_WEBHOOK_SECRET || null });
    console.log(`product registration ${e.KX_PRODUCT}: ${outcome}`);
  } finally { await prisma.$disconnect(); }
}
main().catch((err) => { console.error(String(err instanceof Error ? err.message : err)); process.exit(1); });
