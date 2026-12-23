/**
 * Standalone fake provider for CI jobs that boot the real marketplace (site-audit): the same signed-HTTP peer the test harness uses, with a demo catalogue written
 * into the shared database the way the provider's own projection would. Not the real provider (that is kiorly-provider-services); never started outside CI or a
 * developer machine. Reads the database from DATABASE_URL. Env: FAKE_PROVIDER_PORT (default 4351), SEPARATION_PORT_SECRET (32+ chars, must equal the marketplace's).
 */
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { FakeProvider } from './fake-provider';
import { FakeKiorly } from './fake-kiorly';
import { providerRowFromDto } from './provider-rows';

const DEMO = [
  { id: 'lst_demo_1', specialty: 'paediatrics', nameEn: 'Dr Sara Hassan', nameAr: 'د. سارة حسن', area: 'Maadi', governorate: 'Cairo', fee: 300 },
  { id: 'lst_demo_2', specialty: 'dentistry', nameEn: 'Dr Omar Fathy', nameAr: 'د. عمر فتحي', area: 'Nasr City', governorate: 'Cairo', fee: 250 },
  { id: 'lst_demo_3', specialty: 'dermatology', nameEn: 'Dr Mona Adel', nameAr: 'د. منى عادل', area: 'Smouha', governorate: 'Alexandria', fee: 350 },
  { id: 'lst_demo_4', specialty: 'cardiology', nameEn: 'Dr Karim Nabil', nameAr: 'د. كريم نبيل', area: 'Heliopolis', governorate: 'Cairo', fee: 400 },
];

async function main() {
  const secret = process.env.SEPARATION_PORT_SECRET;
  if (!secret || secret.length < 32) throw new Error('SEPARATION_PORT_SECRET (32+ characters) is required');
  const prisma = new PrismaService(); await prisma.$connect();
  for (const d of DEMO) {
    const dto = FakeKiorly.provider({ id: d.id, clinicId: `cl_${d.id}`, clinicianId: `dr_${d.id}`, specialty: d.specialty, nameEn: d.nameEn, nameAr: d.nameAr, area: d.area, governorate: d.governorate, fee: d.fee });
    // FakeKiorly.provider() names every clinic "Nile Clinic": four clinic pages with one title fail the SEO audit (DUPLICATE_TITLE) once their
    // slugs exist (see the GrowthSlug seed below). Give each demo clinic its own name so the clinic pages are distinguishable.
    dto.clinic.nameEn = `${d.nameEn} Clinic`;
    dto.clinic.nameAr = `عيادة ${d.nameAr}`;
    const row = providerRowFromDto(dto);
    await (prisma.provider as any).upsert({ where: { id: row.id }, create: row, update: row });
  }
  // The doctor and clinic pages (and their sitemap entries) are resolved through GrowthSlug: a provider row alone has no canonical URL.
  // After the separation nothing else seeds slugs for these CI demo rows (on TEST the provider onboarding flow does), so the site audit saw a
  // sitemap without doctor/clinic entries and Lighthouse fell back to demo slugs that answered 404 (score 0 on all 8 doctor/clinic runs).
  for (const d of DEMO) {
    const base = d.nameEn.toLowerCase().replace(/^dr\s+/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const doctor = { market: 'EG', entityType: 'DOCTOR', entityId: d.id, slug: base };
    await (prisma.growthSlug as any).upsert({ where: { market_entityType_entityId: { market: 'EG', entityType: 'DOCTOR', entityId: d.id } }, create: doctor, update: { slug: base } });
    const clinicId = `cl_${d.id}`;
    const clinic = { market: 'EG', entityType: 'CLINIC', entityId: clinicId, slug: `clinic-${base}` };
    await (prisma.growthSlug as any).upsert({ where: { market_entityType_entityId: { market: 'EG', entityType: 'CLINIC', entityId: clinicId } }, create: clinic, update: { slug: `clinic-${base}` } });
  }
  const fake = new FakeProvider({ port: Number(process.env.FAKE_PROVIDER_PORT ?? 4351), secret }).attach(prisma);
  // Public pages (sitemap, hubs, provider pages) read provider rows through the data plane (seeded above); the one handle call they make is care-type availability.
  fake.on('catalog', 'careTypeEnabled', async () => ({ enabled: true }));
  await fake.start();
  console.log(`fake provider listening on ${fake.url} (${DEMO.length} demo providers)`);
  const stop = async () => { await fake.stop(); await prisma.$disconnect(); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
main().catch((e) => { console.error(e); process.exit(1); });
