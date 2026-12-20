import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

/**
 * Assist-grant header. X-Kiorly-Assist is the canonical name; X-Kiorex-Assist is still accepted on read for N-1 clients (never written by this repo).
 * TODO-REMOVE 2027-03-31: drop LEGACY_ASSIST_HEADER once no client sends it (the web app already sends the Kiorly name).
 */
export const ASSIST_HEADER = 'x-kiorly-assist';
export const LEGACY_ASSIST_HEADER = 'x-kiorex-assist';

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

export function readAssistHeader(headers: Record<string, string | string[] | undefined>): string | undefined {
  return one(headers[ASSIST_HEADER]) || one(headers[LEGACY_ASSIST_HEADER]) || undefined;
}

export const AssistId = createParamDecorator((_data: unknown, ctx: ExecutionContext): string | undefined => readAssistHeader(ctx.switchToHttp().getRequest().headers ?? {}));
