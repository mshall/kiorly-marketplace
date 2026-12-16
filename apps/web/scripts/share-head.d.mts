export const LANGS: string[];
export const LOCALE: Record<string, string>;
export const DIR: Record<string, string>;
export const HOME_COPY: Record<"ar" | "en", { title: string; description: string; ogTitle: string; ogDescription: string; imageAlt: string; keywords: string }>;
export function esc(s: unknown): string;
export function localizeHead(html: string, o: { lang: string; title: string; desc: string; ogTitle?: string; ogDesc?: string; imageAlt?: string; keywords?: string; url: string; alternates: Record<string, string>; robots?: string }): string;
