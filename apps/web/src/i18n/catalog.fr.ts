// French catalogue of the patient web, ONE lazy chunk (loaded by the i18next backend in index.ts only when fr is selected). MACHINE_DRAFT; T3 keys are held back (critical.ts) and
// fall through to the approved source. Generated shape: keep in step with catalog.ts `assemble`.
import { assemble } from "./catalog";
import { splitHeld, type Tree } from "./critical";
import main from "./locales/fr.json";
import sr from "./searchDepth.fr.json";
import referral from "./referral.fr.json";
import sponsored from "./sponsored.fr.json";
import continuity from "./continuity.fr.json";
import care from "./care.fr.json";
import corporate from "./corporate.fr.json";
import loyalty from "./loyalty.fr.json";
import dx from "./diagnostics.fr.json";
import rxc from "./rxChoice.fr.json";
import rxw from "./rxWallet.fr.json";
import passport from "./passport.fr.json";
import lp from "./lp.fr.json";
import fb from "./feedback.fr.json";
import apply from "./apply.fr.json";
import rel from "./reliability.fr.json";
import careHub from "./careHub.fr.json";
import pro from "./pro.fr.json";
import idn from "./identity.fr.json";
import mt from "./medicalTravel.fr.json";
import ra from "./revenueAssurance.fr.json";
import ob from "./ob.fr.json";
import lang from "./lang.fr.json";
import sd from "./siteDomains.fr.json";
import mw from "./myWebsite.fr.json";
import swl from "./siteRequests.fr.json";
import psr from "./patientSiteRequests.fr.json";

const full = assemble({ main, sr, referral, sponsored, continuity, care, corporate, loyalty, dx, rxc, rxw, passport, lp, fb, apply, rel, careHub, pro, idn, mt, ra, ob, lang, sd, mw, swl, psr } as never) as Tree;
const split = splitHeld(full);

/** Served tree (T3 keys removed). */
export const served = split.served;
/** Runtime keys held for native review in fr. */
export const held = split.held;
export default served;
