// CloudFront Function (viewer-request, runtime cloudfront-js-2.0) for the patient web SPA: single source, read by infra/tofu/modules/aws/cdn-edge (file())
// and by the workspace static_site module (rewrite = "spa-prerender"). Keep it ES5-style; apps/web/src/__tests__/edge-share.test.ts runs it.
//
// Why: link-preview crawlers do not run JavaScript, so the language of a shared link must be in the HTML the edge serves.
//   - /api/* and any path with a file extension: untouched.
//   - a path whose first segment is /ar or /en (the convention of src/i18n/langRoute.ts) gets the shell of THAT language:
//       information pages  -> /prerender/<lang>/<slug>.html            (scripts/info-shells.mjs)
//       sign-in, welcome   -> /prerender/<lang>/signin.html, welcome.html
//       link families      -> /prerender/<lang>/share-<family>.html    (scripts/share-families.mjs: tokens, invitations, profile and search links)
//       the language home and every other prefixed path -> /prerender/<lang>/home.html
//   - an unprefixed path with ?lang=ar|en is redirected (302) to the prefixed path, keeping the other query parameters;
//     the redirect keeps one URL scheme (path prefix) and lets the crawler follow to the right language.
//   - an unprefixed path with no ?lang keeps today's behaviour: /index.html (Arabic default, the SPA picks the stored language).
function handler(event) {
  var request = event.request;
  var uri = request.uri || "";
  if (uri.indexOf("/api") === 0) return request;
  if (uri.indexOf(".") !== -1) return request;
  var p = uri.replace(/\/+$/, "");
  var m = /^\/(ar|en|fr|es)(\/.*)?$/.exec(p);
  if (!m) {
    var qs = request.querystring || {};
    var ql = qs.lang && qs.lang.value;
    if (ql === "ar" || ql === "en") {
      var rest = [];
      for (var k in qs) {
        if (k === "lang") continue;
        var v = qs[k];
        var list = v.multiValue || [v];
        for (var i = 0; i < list.length; i++) rest.push(list[i].value === "" ? k : k + "=" + list[i].value);
      }
      return {
        statusCode: 302,
        statusDescription: "Found",
        headers: { location: { value: "/" + ql + (p === "" || p === "/" ? "" : p) + (rest.length ? "?" + rest.join("&") : "") }, "cache-control": { value: "public, max-age=300" } },
      };
    }
    request.uri = "/index.html";
    return request;
  }
  var lang = m[1];
  // fr and es have no prerendered shells (human-reviewed share copy does not exist yet): the SPA shell answers, the app picks the language from the URL when its flag is ON
  if (lang === "fr" || lang === "es") { request.uri = "/index.html"; return request; }
  var tail = m[2] || "";
  var info = /^\/(discover|doctors|specialties|clinics|pharmacy|laboratory|radiology|dental|nursing|physiotherapy|telemedicine|surgery|medical-tourism|health-passport|family|insurance|payments|assistant|download|help|about|contact|anatomy|privacy|terms|support|complaints|refunds|data-access|status|trust|health-vault|how-it-works|early-access|for-business)$/.exec(tail);
  if (info) {
    request.uri = "/prerender/" + lang + "/" + info[1] + ".html";
    return request;
  }
  var families = [
    ["signin", /^\/signin$/],
    ["welcome", /^\/welcome$/],
    ["visit", /^\/visit-status\/[^/]+$/],
    ["review", /^\/(review\/[^/]+|rate\/[^/]+\/[^/]+)$/],
    ["survey", /^\/survey\/[^/]+$/],
    ["shared", /^\/wallet\/shared\/[^/]+$/],
    ["invite", /^(\/[a-z]{2})?\/invite\/[^/]+$/],
    ["activate", /^(\/[a-z]{2})?\/activate\/[^/]+$/],
    ["profile", /^\/((doctors|professionals)\/[^/]+|providers\/[^/]+\/[^/]+)$/],
    ["partner", /^\/medical-travel\/p\/[^/]+$/],
    ["search", /^\/(search|services|professionals)$/]
  ];
  for (var j = 0; j < families.length; j++) {
    if (families[j][1].test(tail)) {
      var key = families[j][0];
      request.uri = "/prerender/" + lang + "/" + (key === "signin" || key === "welcome" ? key : "share-" + key) + ".html";
      return request;
    }
  }
  request.uri = "/prerender/" + lang + "/home.html";
  return request;
}
