import { describe, expect, it } from 'vitest';
import { sharedUrl } from '../../src/server/modules/reading-list/http/routes.js';

describe('link from a share sheet', () => {
  it('takes a plain URL, the first URL in shared text, or one from a list', () => {
    expect(sharedUrl(' https://youtu.be/abc?si=x ')).toBe('https://youtu.be/abc?si=x');
    expect(sharedUrl('Schau mal: https://example.org/a-b?x=1. Gruß')).toBe('https://example.org/a-b?x=1');
    expect(sharedUrl('„Titel“ (https://example.org/x)')).toBe('https://example.org/x');
    expect(sharedUrl(['Kein Link', 'https://example.org/y'])).toBe('https://example.org/y');
    expect(sharedUrl('kein link')).toBe('kein link');
  });
});
