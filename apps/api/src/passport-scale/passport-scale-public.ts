export { PassportScaleModule } from './passport-scale.module';
export { PassportLaunchService } from './launch.service';
export { passportScaleOn, simulationAllowed } from './passport-scale-flags'; // V3 g2 additive: simulation gate
export * from './launch-core'; // V2 g5 additive hook: the pure launch-state machine is consumed by passport-v2-g5 (modes, most-restrictive resolution)
export { wilson, payloadFingerprint } from './growth-core'; // V3 g5 additive hook: app growth reuses the interval and replay fingerprint
export type { StoredEvent, View, Window } from './growth-core';
export { pseudonym as passportScalePseudonym } from './passport-scale-support';
