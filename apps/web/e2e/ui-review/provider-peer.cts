// Provider peer for the UI-review stack (W178, #514). After the service separation the marketplace reads providers through the provider zone, so the private stack boots the in-repo
// fake provider peer (signed ports, test only) over the same database and writes the SAME three fixture providers e2e/home/fake-kiorly-server.cts serves (lst_doc, lst_nurse, lst_physio),
// the way the provider's projection would. Not the real provider; never started outside the private stack.
import { PrismaService } from "@kiorly/platform/prisma/prisma.service";
import { FakeProvider } from "../../../api/test/fake-provider";
import { FakeKiorly } from "../../../api/test/fake-kiorly";
import { providerRowFromDto } from "../../../api/test/provider-rows";

async function main() {
  const secret = process.env.SEPARATION_PORT_SECRET;
  if (!secret || secret.length < 32) throw new Error("SEPARATION_PORT_SECRET (32+ characters) is required");
  const prisma = new PrismaService(); await prisma.$connect();
    const doc = FakeKiorly.provider({ id: "lst_doc", clinicianId: "dr_doc", clinicId: "cl_doc", specialty: "family_medicine", nameEn: "Dr Hala Mansour", nameAr: "د. هالة منصور", typeId: "typ_doc", fee: 300 });
    const nurse = FakeKiorly.provider({ id: "lst_nurse", clinicianId: "dr_nurse", clinicId: "cl_nurse", profession: "NURSE", edition: "NURSE", serviceLocations: ["HOME"], coverageDistricts: ["maadi", "nasr-city"], assignsClinician: true, register: "NURSING_SYNDICATE", specialty: "nursing", nameEn: "Nile Home Nursing", nameAr: "النيل للتمريض المنزلي", typeId: "typ_home", feeServiceLocation: "HOME", fee: 200, homeSurcharge: 50 });
    const physio = FakeKiorly.provider({ id: "lst_physio", clinicianId: "dr_physio", clinicId: "cl_physio", profession: "PHYSIOTHERAPIST", serviceLocations: ["IN_CLINIC", "HOME"], coverageDistricts: ["maadi"], register: "PHYSIO_SYNDICATE", specialty: "physio_therapy", nameEn: "Dr Karim Fouad (physio)", nameAr: "د. كريم فؤاد (علاج طبيعي)", typeId: "typ_phys_clinic", feeServiceLocation: "IN_CLINIC", fee: 250 });
    (physio.provider.fees as unknown[]).push({ appointmentTypeId: "typ_phys_home", nameEn: "Home session", nameAr: "جلسة منزلية", amount: 250, currency: "EGP", serviceLocation: "HOME", homeSurcharge: 40 });
  for (const dto of [doc, nurse, physio]) {
    const row = providerRowFromDto(dto);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (prisma.provider as any).upsert({ where: { id: row.id }, create: row, update: row });
  }
  const fake = new FakeProvider({ port: Number(process.env.FAKE_PROVIDER_PORT ?? 4351), secret }).attach(prisma);
  fake.on("catalog", "careTypeEnabled", async () => ({ enabled: true }));
  await fake.start();
  console.log(`fake provider listening on ${fake.url} (3 ui-review providers)`);
  const stop = async () => { await fake.stop(); await prisma.$disconnect(); process.exit(0); };
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
}
main().catch((e) => { console.error(e); process.exit(1); });
