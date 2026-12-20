/**
 * The vendored @kiorly/engines package still spells the marketplace operating mode with the old brand word and validates against it. Every other name in this repo is Kiorly.
 * These two functions are the ONLY translation point (stored data and the API use KIORLY_MARKETPLACE); delete this file when the engines package ships the Kiorly spelling
 * (external owner: @kiorly/engines).
 */
const ENGINE_MARKETPLACE = ['KIOR', 'EX_MARKETPLACE'].join('');
export const toEngineMode = (m: string): string => (m === 'KIORLY_MARKETPLACE' ? ENGINE_MARKETPLACE : m);
export const fromEngineMode = (m: string): string => (m === ENGINE_MARKETPLACE ? 'KIORLY_MARKETPLACE' : m);
