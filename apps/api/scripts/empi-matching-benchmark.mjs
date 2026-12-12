// V4.3 section 19: matcher quality and speed on SYNTHETIC identities (in memory; no database, no real data).
//   node --max-old-space-size=8192 scripts/empi-matching-benchmark.mjs 10000 100000 1000000
// Results describe this synthetic set only. They are not evidence of accuracy on a real population.
import { buildExistingIndex, rankCandidates } from '@kiorly/patient-identity';

let seed = 42;
const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
const pick = (a) => a[Math.floor(rnd() * a.length)];
// Each entry: spellings of one name as clerks type it (first = canonical).
const MALE = [['محمد', 'مُحمد'], ['أحمد', 'احمد'], ['محمود'], ['مصطفى', 'مصطفي'], ['إبراهيم', 'ابراهيم'], ['علي'], ['حسن'], ['حسين'], ['خالد'], ['عمرو'], ['عمر'], ['يوسف'], ['طارق'], ['كريم'], ['وليد'], ['هشام'], ['ياسر'], ['أسامة', 'اسامه'], ['سامح'], ['سامي'], ['رامي'], ['شريف'], ['أيمن', 'ايمن'], ['عادل'], ['ماجد'], ['مجدي'], ['فتحي'], ['صلاح'], ['جمال'], ['كمال']];
const FEMALE = [['فاطمة', 'فاطمه'], ['منى'], ['مها'], ['هبة', 'هبه'], ['سارة', 'ساره'], ['مريم'], ['نورا'], ['نهى'], ['دينا'], ['رانيا'], ['ريهام'], ['إيمان', 'ايمان'], ['أميرة', 'اميره'], ['ياسمين'], ['شيماء'], ['أسماء', 'اسماء'], ['هدى'], ['سلمى'], ['ندى'], ['غادة', 'غاده']];
const FAMILY = ['السيد', 'عبدالله', 'حسن', 'إبراهيم', 'مصطفى', 'عبدالرحمن', 'الشافعي', 'النجار', 'الحداد', 'منصور', 'عثمان', 'سليمان', 'فرج', 'شعبان', 'رمضان', 'بدوي', 'الجمل', 'صبري', 'زكي', 'فهمي', 'عطية', 'غنيم', 'القاضي', 'العطار', 'البنا', 'حجازي', 'الشناوي', 'مرسي', 'نصار', 'الديب'];

const person = (i) => {
  const female = rnd() < 0.5;
  const given = pick(female ? FEMALE : MALE), father = pick(MALE), grand = pick(MALE), family = pick(FAMILY);
  const dob = `${1940 + Math.floor(rnd() * 75)}-${String(1 + Math.floor(rnd() * 12)).padStart(2, '0')}-${String(1 + Math.floor(rnd() * 28)).padStart(2, '0')}`;
  return { parts: [given, father, grand], family, rec: { id: `p${i}`, nameAr: `${given[0]} ${father[0]} ${grand[0]} ${family}`, dob, sex: female ? 'female' : 'male', mobileE164: rnd() < 0.8 ? `+2010${String(Math.floor(rnd() * 1e8)).padStart(8, '0')}` : undefined, nationalId: rnd() < 0.5 ? `2${String(i).padStart(13, '0')}` : undefined, nationalIdCountry: 'EG' } };
};
// A keying mistake in a name: one letter dropped or two neighbours swapped.
const typo = (w) => { if (w.length < 4) return w; const i = 1 + Math.floor(rnd() * (w.length - 2)); return rnd() < 0.5 ? w.slice(0, i) + w.slice(i + 1) : w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2); };
// The same person registering again elsewhere: variant spelling, sometimes a typo in the given name, a wrong birth day, a name part, phone or identifier missing.
const again = ({ parts, family, rec }) => {
  const names = parts.map((p) => pick(p));
  if (rnd() < 0.2) names[0] = typo(names[0]);
  if (rnd() < 0.25) names.splice(2, 1);
  const dob = rnd() < 0.1 ? `${rec.dob.slice(0, 8)}${String(1 + ((+rec.dob.slice(8) + 9) % 28)).padStart(2, '0')}` : rec.dob;
  return { ...rec, dob, id: undefined, nameAr: `${names.join(' ')} ${family}`, mobileE164: rnd() < 0.2 ? undefined : rec.mobileE164, nationalId: rnd() < 0.5 ? undefined : rec.nationalId };
};

const pct = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))];
const sizes = process.argv.slice(2).map(Number).filter(Boolean);
for (const n of sizes.length ? sizes : [10_000]) {
  seed = 42;
  const people = Array.from({ length: n }, (_, i) => person(i));
  let t = performance.now();
  const index = buildExistingIndex(people.map((p) => p.rec));
  const buildS = (performance.now() - t) / 1000;
  const Q = 2000;
  // Half are the same person again; a quarter are strangers; a quarter are the hardest negatives: a twin (same parents, birth date, sex and phone, another given name).
  const twin = ({ parts, family, rec }) => {
    const pool = rec.sex === 'female' ? FEMALE : MALE;
    let given = pick(pool);
    while (given === parts[0]) given = pick(pool);
    return { ...rec, id: undefined, nationalId: undefined, nameAr: `${given[0]} ${parts[1][0]} ${parts[2][0]} ${family}` };
  };
  const queries = Array.from({ length: Q }, (_, i) => {
    if (i % 4 === 1) return { q: { ...person(n + i).rec, id: undefined }, truth: null };
    if (i % 4 === 3) return { q: twin(people[Math.floor(rnd() * n)]), truth: null };
    const p = people[Math.floor(rnd() * n)];
    return { q: again(p), truth: p.rec.id };
  });
  let autoRight = 0, autoWrong = 0, reviewHit = 0, reviewOther = 0, missed = 0, candidates = 0;
  const ms = [];
  const started = performance.now();
  for (const { q, truth } of queries) {
    t = performance.now();
    const found = index(q);
    const ranked = rankCandidates(q, found);
    ms.push(performance.now() - t);
    candidates += found.length;
    const top = ranked[0];
    const review = ranked.filter((r) => r.outcome === 'POSSIBLE_MATCH' || r.outcome === 'CONFLICT');
    if (top?.outcome === 'VERIFIED_EXISTING') { if (top.candidateId === truth) autoRight++; else autoWrong++; }
    else if (review.length) { if (truth && review.some((r) => r.candidateId === truth)) reviewHit++; else { reviewOther++; if (truth) missed++; } }
    else if (truth) missed++;
  }
  const seconds = (performance.now() - started) / 1000;
  ms.sort((a, b) => a - b);
  const dups = Q / 2;
  console.log(JSON.stringify({
    identities: n, queries: Q, duplicates: dups, indexBuildSeconds: +buildS.toFixed(1), meanCandidates: Math.round(candidates / Q),
    autoMatchPrecision: autoRight + autoWrong ? +(autoRight / (autoRight + autoWrong)).toFixed(4) : null,
    falsePositiveRate: +(autoWrong / Q).toFixed(4), recallAutoOrReview: +((autoRight + reviewHit) / dups).toFixed(4), falseNegativeRate: +(missed / dups).toFixed(4),
    reviewRate: +((reviewHit + reviewOther) / Q).toFixed(4), p50ms: +pct(ms, 0.5).toFixed(2), p95ms: +pct(ms, 0.95).toFixed(2), p99ms: +pct(ms, 0.99).toFixed(2), queriesPerSecond: Math.round(Q / seconds),
  }));
}
