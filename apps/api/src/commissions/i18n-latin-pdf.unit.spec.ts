import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { reportToPdf, type ExportReport } from "../growth/corporate/corporate-report-export";
import {
  buildBilingualPdf,
  isolateLtr,
  isolateRtl,
  measureLatinText,
  toVisualOrder,
  unsupportedLatinCodePoints,
  type PdfRow,
} from "@kiorly/platform/commissions/bilingual-pdf";
import { helveticaAdvance, winAnsiByteOrNull } from "@kiorly/platform/common/pdf-latin";

/**
 * KIORLY_I18N_FR_ES W1-ENG-1: Latin accent, enye, inverted punctuation, French apostrophe and guillemet coverage
 * for the server PDF builders. Deterministic: parses the PDF content streams and decodes the WinAnsi bytes.
 */

type Op = { font: "F1" | "F2" | "F3"; size: number; x: number; y: number; text: string; hex: string; page: number };

function contentStreams(pdf: Buffer): string[] {
  return [...pdf.toString("latin1").matchAll(/<< \/Length \d+ >>\nstream\n([\s\S]*?)\nendstream/g)].map((m) => m[1]!);
}

function decodeLiteral(lit: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < lit.length; i++) {
    if (lit[i] !== "\\") bytes.push(lit.charCodeAt(i));
    else if (/[0-7]/.test(lit[i + 1]!)) {
      const oct = lit.slice(i + 1).match(/^[0-7]{1,3}/)![0];
      bytes.push(parseInt(oct, 8));
      i += oct.length;
    } else {
      bytes.push(lit.charCodeAt(i + 1));
      i += 1;
    }
  }
  return new TextDecoder("windows-1252").decode(Uint8Array.from(bytes));
}

function textOps(pdf: Buffer): Op[] {
  const ops: Op[] = [];
  contentStreams(pdf).forEach((stream, page) => {
    for (const m of stream.matchAll(/BT \/(F[123]) ([\d.]+) Tf (-?[\d.]+) (-?[\d.]+) Td (?:\(((?:\\.|[^\\)])*)\)|<([0-9a-f]*)>) Tj ET/g)) {
      ops.push({
        font: m[1] as Op["font"],
        size: Number(m[2]),
        x: Number(m[3]),
        y: Number(m[4]),
        text: m[5] != null ? decodeLiteral(m[5]) : "",
        hex: m[6] ?? "",
        page,
      });
    }
  });
  return ops;
}

const latinText = (pdf: Buffer): string => textOps(pdf).filter((o) => o.font !== "F2").map((o) => o.text).join("\n");

const FR_SAMPLE = "Reçu n° 12 : Hélène Dupré, à l’hôpital « Saint-Étienne » ; cœur, œuvre, où ? Garçon, août, très, naïve, coût";
const ES_SAMPLE = "¿Cómo está, señor Núñez? ¡Gracias! Pingüino, año, niño, cuándo, está, «consulta» ’";
const GLYPH_SET = "é è ê à ç œ ù ñ ¿ ¡ « » ’ É È Ê À Ç Œ Ù Ñ â î ô û ë ï ü ÿ æ ß á í ó ú Á Í Ó Ú Ü";

const A4 = { w: 595.28, margin: 48 };
const T80 = { w: 226.77, margin: 10 };

function render(rows: PdfRow[], format: "A4" | "THERMAL_80" = "A4", direction: "ltr" | "rtl" = "ltr"): Buffer {
  return buildBilingualPdf([{ direction, rows }], { format });
}

describe("W1-ENG-1 Latin glyph coverage (fr, es)", () => {
  it("maps every French and Spanish glyph to a real WinAnsi byte (no missing glyph)", () => {
    assert.deepEqual(unsupportedLatinCodePoints(FR_SAMPLE), []);
    assert.deepEqual(unsupportedLatinCodePoints(ES_SAMPLE), []);
    assert.deepEqual(unsupportedLatinCodePoints(GLYPH_SET), []);
    const expected: Record<string, number> = {
      "é": 0xe9, "è": 0xe8, "ê": 0xea, "à": 0xe0, "ç": 0xe7, "œ": 0x9c, "ù": 0xf9, "ñ": 0xf1, "¿": 0xbf, "¡": 0xa1,
      "«": 0xab, "»": 0xbb, "’": 0x92, "Œ": 0x8c, "ü": 0xfc, "Ñ": 0xd1,
    };
    for (const [ch, byte] of Object.entries(expected)) assert.equal(winAnsiByteOrNull(ch.codePointAt(0)!), byte, ch);
    // Characters Helvetica/WinAnsi cannot draw are reported, not silently dropped.
    assert.deepEqual(unsupportedLatinCodePoints("Ω😀"), [0x3a9, 0x1f600]);
  });

  for (const format of ["A4", "THERMAL_80"] as const) {
    it(`renders fr and es samples byte-exact in the PDF (${format}), no "?" substitution`, () => {
      const rows: PdfRow[] = [FR_SAMPLE, ES_SAMPLE, GLYPH_SET].map((text) => ({ kind: "text", text, size: 8 }));
      const pdf = render(rows, format);
      const drawn = textOps(pdf).filter((o) => o.font === "F1").map((o) => o.text).join(" ").replace(/\s+/g, " ");
      for (const sample of [FR_SAMPLE, ES_SAMPLE, GLYPH_SET]) {
        for (const word of sample.split(/ +/)) assert.ok(drawn.includes(word), `missing ${JSON.stringify(word)} in ${format}`);
      }
      assert.ok(!drawn.includes("?") || drawn.split("?").length - 1 === (FR_SAMPLE + ES_SAMPLE).split("?").length - 1);
    });
  }

  it("bold Latin text keeps the accents too", () => {
    const pdf = render([{ kind: "text", text: "Œuvre ñandú ¿qué? «ça»", bold: true }]);
    const op = textOps(pdf).find((o) => o.font === "F3")!;
    assert.equal(op.text, "Œuvre ñandú ¿qué? «ça»");
  });

  it("draws the French narrow no-break space (U+202F) and NBSP as a space, never as ?", () => {
    const amount = "1 250,50 EGP";
    const pdf = render([{ kind: "pair", label: "Montant total :", value: amount }]);
    const all = latinText(pdf);
    assert.ok(all.includes("1 250,50 EGP"), all);
    assert.ok(all.includes("Montant total :"), all);
    assert.ok(!all.includes("?"));
  });

  it("mixed Arabic document: Latin names with accents stay in Helvetica, Arabic glyphs are never .notdef", () => {
    const pdf = render(
      [{ kind: "text", text: "المريض: José Núñez / Hélène Dupré ¿ok? رقم 12" }],
      "A4",
      "rtl",
    );
    const ops = textOps(pdf);
    const latin = ops.filter((o) => o.font === "F1").map((o) => o.text).join("|");
    assert.ok(latin.includes("José Núñez"), latin);
    assert.ok(latin.includes("Hélène Dupré"), latin);
    const arabic = ops.filter((o) => o.font === "F2");
    assert.ok(arabic.length > 0);
    for (const op of arabic) {
      for (let i = 0; i < op.hex.length; i += 4) assert.notEqual(op.hex.slice(i, i + 4), "0000", "Arabic .notdef glyph");
    }
  });
});

describe("W1-ENG-1 bidi isolation of mixed Arabic / Latin", () => {
  it("keeps an isolated Latin identifier and phone number in logical order inside Arabic text", () => {
    const id = "INV-2026/0042";
    const phone = "+20 100 123 4567";
    const visual = toVisualOrder(`فاتورة ${isolateLtr(id)} للمريض ${isolateLtr(phone)}`, "rtl");
    assert.ok(visual.includes(id), visual);
    assert.ok(visual.includes(phone), visual);
  });

  it("keeps an isolated Arabic name readable inside a French sentence and never draws the control marks", () => {
    const pdf = render([{ kind: "text", text: `Patient : ${isolateRtl("محمد علي")} (dossier ${isolateLtr("KX-12")})` }]);
    const ops = textOps(pdf);
    assert.ok(ops.some((o) => o.font === "F2"));
    assert.ok(ops.filter((o) => o.font === "F1").map((o) => o.text).join("").includes("KX-12"));
    assert.ok(!ops.some((o) => o.text.includes("?")));
  });

  it("mirrors guillemets inside a right-to-left run (Bidi_Mirrored)", () => {
    const visual = toVisualOrder("«نص»", "rtl");
    assert.ok(visual.startsWith("«") && visual.endsWith("»"));
    assert.equal(toVisualOrder("« text »", "ltr"), "« text »");
  });

  it("LRM and RLM marks are honoured and not drawn", () => {
    const pdf = render([{ kind: "text", text: "A‎B‏C" }]);
    assert.equal(latinText(pdf).replace(/\s/g, ""), "ABC");
  });
});

describe("W1-ENG-1 wrapping, thermal width and page breaks with longer FR/ES text", () => {
  const LONG_FR =
    "Consultation de suivi en cardiologie avec électrocardiogramme et échographie transthoracique de contrôle";
  const LONG_ES = "Consulta de seguimiento de cardiología con electrocardiograma y ecocardiografía transtorácica de control";

  function assertWithinStrip(pdf: Buffer, strip: { w: number; margin: number }) {
    for (const op of textOps(pdf).filter((o) => o.font !== "F2")) {
      const w = measureLatinText(op.text, op.size, op.font === "F3");
      assert.ok(op.x >= strip.margin - 0.5, `left overflow x=${op.x} ${op.text}`);
      assert.ok(op.x + w <= strip.w - strip.margin + 0.5, `right overflow ${op.x + w} > ${strip.w - strip.margin}: ${op.text}`);
    }
  }

  it("80 mm receipt: long fr and es labels wrap beside the amount instead of overprinting it", () => {
    for (const label of [LONG_FR, LONG_ES]) {
      const pdf = render(
        [
          { kind: "pair", label, value: "1 250,50 EGP", size: 9 },
          { kind: "pair", label: "Total", value: "1 250,50 EGP", size: 11, bold: true },
        ],
        "THERMAL_80",
      );
      assertWithinStrip(pdf, T80);
      const labelOps = textOps(pdf).filter((o) => o.size === 9 && !o.text.includes("EGP"));
      assert.ok(new Set(labelOps.map((o) => o.y)).size >= 2, "label wrapped onto more lines");
      // the amount stays on the first line, right aligned
      const first = textOps(pdf).filter((o) => o.size === 9);
      const amount = first.find((o) => o.text.includes("EGP"))!;
      assert.equal(amount.y, Math.max(...first.map((o) => o.y)));
    }
  });

  it("columns rows wrap overlong cells inside their column", () => {
    const pdf = render(
      [{ kind: "columns", cells: [LONG_FR, "2", "300,00", "600,00"], widths: [5, 1, 2, 2], size: 8 }],
      "THERMAL_80",
    );
    assertWithinStrip(pdf, T80);
    assert.ok(new Set(textOps(pdf).map((o) => o.y)).size >= 2);
  });

  it("a long unbroken token is hard-split instead of running off the strip", () => {
    const pdf = render([{ kind: "text", text: `Réf. ${"ÉÀÑÇ".repeat(20)}-1234567890`, size: 9 }], "THERMAL_80");
    assertWithinStrip(pdf, T80);
  });

  it("NBSP keeps French punctuation attached to its word when wrapping", () => {
    const text = `${"Mot ".repeat(12)}dernier : 12 € « fin »`;
    const pdf = render([{ kind: "text", text, size: 10 }], "THERMAL_80");
    for (const op of textOps(pdf)) {
      assert.ok(!op.text.startsWith(":") && !op.text.startsWith("»") && !op.text.startsWith("€"), op.text);
    }
  });

  it("A4: long fr and es text breaks across pages with every baseline above the bottom margin", () => {
    const rows: PdfRow[] = [];
    for (let i = 0; i < 70; i++) {
      rows.push({ kind: "text", text: `${i + 1}. ${i % 2 ? LONG_FR : LONG_ES}. Posologie : 2 comprimés/día, après le repas.` });
      rows.push({ kind: "pair", label: i % 2 ? LONG_FR : LONG_ES, value: "99 999,99 EGP" });
    }
    const pdf = render(rows);
    const pages = contentStreams(pdf).length;
    assert.ok(pages >= 3, `pages=${pages}`);
    assertWithinStrip(pdf, A4);
    for (const op of textOps(pdf)) assert.ok(op.y >= A4.margin - 0.01, `baseline ${op.y} below margin`);
    assert.equal(new Set(textOps(pdf).map((o) => o.page)).size, pages);
  });

  it("Helvetica advance for accents equals the base letter; special glyphs are measured", () => {
    assert.equal(helveticaAdvance("é".codePointAt(0)!), helveticaAdvance("e".codePointAt(0)!));
    assert.equal(helveticaAdvance("ñ".codePointAt(0)!), helveticaAdvance("n".codePointAt(0)!));
    assert.equal(helveticaAdvance("œ".codePointAt(0)!), 944);
    assert.equal(helveticaAdvance("¿".codePointAt(0)!), 611);
    assert.equal(helveticaAdvance("’".codePointAt(0)!), 222);
    assert.equal(helveticaAdvance("A".codePointAt(0)!), 667);
  });
});

describe("W1-ENG-1 amounts are identical in minor units across en, fr, es", () => {
  const MINOR = 125_050_987; // 1,250,509.87 EGP
  const fmt = (locale: string) =>
    new Intl.NumberFormat(locale, { style: "decimal", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(MINOR / 100);

  it("the rendered amount parses back to the same minor units for en, fr and es", () => {
    for (const locale of ["en-GB", "fr-FR", "fr-EG", "es-ES", "es-MX"]) {
      const shown = `${fmt(locale)} EGP`;
      const pdf = render([{ kind: "pair", label: "Total", value: shown, bold: true }], "THERMAL_80");
      const drawn = textOps(pdf).find((o) => o.text.includes("EGP"))!.text;
      assert.ok(!drawn.includes("?"), `${locale}: ${drawn}`);
      const digits = drawn.replace(/[^0-9]/g, "");
      assert.equal(Number(digits), MINOR, `${locale}: ${drawn}`);
    }
  });
});

describe("W1-ENG-1 corporate report PDF (minimal builder)", () => {
  const report: ExportReport = {
    accountId: "cacc_1", k: 10, currency: "EGP",
    enrolment: { enrolled: 120, active: 100, byVerification: { CODE: 80, HR_LIST: 40, DOMAIN_EMAIL: null } },
    utilisation: { membersWhoUsedBenefit: 35, sponsoredVisits: 52, sponsoredValueMinor: 1_040_000 },
    byMonth: [{ month: "2027-01", membersWhoUsedBenefit: 12, sponsoredValueMinor: 240_000 }],
    suppressed: [],
  };
  const meta = (company: string) => ({ company, generatedAt: new Date("2027-03-01T10:00:00Z") });
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

  it("fr/es company names are WinAnsi encoded with the encoding declared (no ? and no mojibake)", () => {
    const raw = reportToPdf(report, meta("Clínica Núñez « Cœur » Hélène")).toString("latin1");
    assert.ok(raw.includes("/Encoding /WinAnsiEncoding"));
    assert.ok(/\\355/.test(raw), "i-acute as octal escape 355");
    assert.ok(/\\234/.test(raw), "oe as octal escape 234");
    assert.ok(/\\361/.test(raw), "n-tilde as octal escape 361");
    assert.ok(!raw.includes("Cl?nica"));
    assert.ok(!/Ã/.test(raw));
  });

  it("ASCII-only and Arabic-only output keeps the exact legacy bytes", () => {
    assert.equal(sha(reportToPdf(report, meta("Acme (Corp)"))), "18be4c7b7e0a5737295a9b661d5b42824624d25556e445c185fc66ad02f88c77");
    assert.equal(sha(reportToPdf(report, meta("شركة"))), "eba53ca7f40c8a09dba27d64f1f900faf308098c7118d372402a412657ed3720");
  });
});

describe("W1-ENG-1 existing ar and en output is unchanged", () => {
  const sample = (ar: boolean): PdfRow[] => [
    {
      kind: "text",
      text: ar
        ? "عيادة الدكتور أحمد - فاتورة رقم INV-2026/0042 (نسخة) 50% +20 100 123 4567"
        : "Dr Ahmed Clinic - Invoice INV-2026/0042 (copy) 50% total due",
      size: 12,
      bold: true,
    },
    { kind: "pair", label: ar ? "الإجمالي" : "Total", value: "1,250.50 EGP" },
    { kind: "columns", cells: ["Visit", "2", "300.00", "600.00"], widths: [4, 1, 2, 2] },
    { kind: "rule" },
    { kind: "gap", height: 6 },
    { kind: "qr", text: "https://x.test/v/abc" },
    ...Array.from({ length: 60 }, (_, i): PdfRow => ({
      kind: "text",
      text: ar
        ? `سطر رقم ${i} من الفاتورة التجريبية الطويلة جدا لاختبار الصفحات`
        : `Line ${i} of the long sample invoice used to test page breaks and wrapping behaviour`,
      size: 10,
    })),
  ];
  // SHA-256 of the page content streams, captured from the implementation before this change.
  const GOLDEN: Record<string, string> = {
    "A4-ar": "ccfd1bac73641f5e4f522209db2229189557b07987b50a3a45f1c004fdc4b78c",
    "A4-en": "ecbe7154900e87b4f6b38feb561be8d1b58a0333c07e19f62bed8dd13d0fcd8c",
    "THERMAL_80-ar": "67b70b0608553300aa94c1080b276e008c951f40c4d5e826981a5ecf4591f95d",
    "THERMAL_80-en": "24186a73ad547a408c47252ecc0748e27ded2bd267d42e6123fa33ac9eb6fb96",
  };
  for (const format of ["A4", "THERMAL_80"] as const) {
    for (const ar of [true, false]) {
      it(`${format} ${ar ? "ar" : "en"} content streams hash to the pre-change value`, () => {
        const pdf = render(sample(ar), format, ar ? "rtl" : "ltr");
        const hash = createHash("sha256").update(contentStreams(pdf).join("\u0000"), "latin1").digest("hex");
        assert.equal(hash, GOLDEN[`${format}-${ar ? "ar" : "en"}`]);
      });
    }
  }
});
