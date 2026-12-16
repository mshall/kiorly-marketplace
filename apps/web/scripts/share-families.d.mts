export interface ShareFamily { key: string; rest: string; ar: [string, string]; en: [string, string] }
export const FAMILIES: ShareFamily[];
export function familyFile(lang: string, key: string): string;
export function homeAlternates(origin: string): Record<string, string>;
export function familyShell(html: string, o: { lang: string; family: ShareFamily; origin: string }): string;
export function homeShell(html: string, o: { lang: string; origin: string }): string;
export function buildShareFiles(html: string, origin: string): Record<string, string>;
