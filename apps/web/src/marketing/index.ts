// Shared Kiorly / Kiorly marketing motion kit. Source of truth: workspace `_marketing/` (copy with scripts/vendor.cjs, never edit a copy).
import { createScene, type SceneController, type SceneFactory, type SceneOptions } from "./runtime";
import { molecule } from "./scenes/molecule";
import { orb } from "./scenes/orb";
import { light } from "./scenes/light";
import { beam } from "./scenes/beam";
import { orbit } from "./scenes/orbit";
import { iris } from "./scenes/iris";
import { grain } from "./scenes/grain";

export * from "./runtime";
export * from "./ui";
export { FORMS, orbitLayout, type FormId } from "./geometry";

export const SCENES = {
  molecule: { factory: molecule, heavy: true },
  orb: { factory: orb, heavy: true },
  light: { factory: light, heavy: true },
  beam: { factory: beam, heavy: false },
  orbit: { factory: orbit, heavy: true },
  iris: { factory: iris, heavy: false }, // sits beside the grain reveal, and only one heavy scene animates at a time
  grain: { factory: grain, heavy: true },
} satisfies Record<string, { factory: SceneFactory; heavy: boolean }>;
export type SceneName = keyof typeof SCENES;

export function mountScene(host: HTMLElement, name: SceneName, opts: SceneOptions = {}): SceneController {
  return createScene(host, SCENES[name].factory, { heavy: SCENES[name].heavy, ...opts });
}
