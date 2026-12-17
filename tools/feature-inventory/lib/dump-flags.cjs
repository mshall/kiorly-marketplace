// Prints the real FLAG_CATALOGUE (apps/api/src/control-plane/flag-catalogue.ts) as JSON. Run through ts-node by generate.mjs.
const { FLAG_CATALOGUE } = require("../../../apps/api/src/control-plane/flag-catalogue.ts");
process.stdout.write(JSON.stringify({ flags: FLAG_CATALOGUE.map((f) => ({ key: f.key, product: f.product, class: f.class, scopes: f.scopes, dependsOn: f.dependsOn, launchLocked: !!f.launchLocked, moneyPath: !!f.moneyPath, gateHint: f.gateHint ?? null, gateIds: f.gateIds ?? null, whenOff: f.whenOff })) }));
