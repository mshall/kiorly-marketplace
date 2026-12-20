import { readAssistHeader } from './assist-header';

describe('assist header dual-read', () => {
  it('reads the Kiorly name', () => expect(readAssistHeader({ 'x-kiorly-assist': 'g1' })).toBe('g1'));
  it('still reads the legacy name (N-1 clients)', () => expect(readAssistHeader({ 'x-kiorex-assist': 'g2' })).toBe('g2'));
  it('prefers the Kiorly name when both are sent', () => expect(readAssistHeader({ 'x-kiorly-assist': 'new', 'x-kiorex-assist': 'old' })).toBe('new'));
  it('is undefined when absent or empty', () => { expect(readAssistHeader({})).toBeUndefined(); expect(readAssistHeader({ 'x-kiorly-assist': '' })).toBeUndefined(); });
});
