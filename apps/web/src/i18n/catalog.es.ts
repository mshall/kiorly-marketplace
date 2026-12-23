// Spanish catalogue of the patient web, ONE lazy chunk (loaded by the i18next backend in index.ts only when es is selected). MACHINE_DRAFT; T3 keys are held back (critical.ts) and
// fall through to the approved source. Generated shape: keep in step with catalog.ts `assemble`.
import { assemble } from "./catalog";
import { splitHeld, type Tree } from "./critical";
import main from "./locales/es.json";
import sr from "./searchDepth.es.json";
import referral from "./referral.es.json";
import sponsored from "./sponsored.es.json";
import continuity from "./continuity.es.json";
import care from "./care.es.json";
import corporate from "./corporate.es.json";
import loyalty from "./loyalty.es.json";
import dx from "./diagnostics.es.json";
import rxc from "./rxChoice.es.json";
import rxw from "./rxWallet.es.json";
import passport from "./passport.es.json";
import lp from "./lp.es.json";
import fb from "./feedback.es.json";
import apply from "./apply.es.json";
import rel from "./reliability.es.json";
import careHub from "./careHub.es.json";
import pro from "./pro.es.json";
import idn from "./identity.es.json";
import mt from "./medicalTravel.es.json";
import ra from "./revenueAssurance.es.json";
import ob from "./ob.es.json";
import lang from "./lang.es.json";
import sd from "./siteDomains.es.json";
import mw from "./myWebsite.es.json";
import swl from "./siteRequests.es.json";
import psr from "./patientSiteRequests.es.json";

const full = assemble({ main, sr, referral, sponsored, continuity, care, corporate, loyalty, dx, rxc, rxw, passport, lp, fb, apply, rel, careHub, pro, idn, mt, ra, ob, lang, sd, mw, swl, psr } as never) as Tree;
const split = splitHeld(full);

/** Served tree (T3 keys removed). */
export const served = split.served;
/** Runtime keys held for native review in es. */
export const held = split.held;
export default served;
