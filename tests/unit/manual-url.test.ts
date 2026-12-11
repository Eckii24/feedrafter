import { expect, it } from 'vitest';
import { canonicalManualUrl } from '../../src/server/modules/reading-list/application/manual-url.js';

it('canonicalizes only URL structure, preserving query semantics and remaining idempotent', () => {
  const canonical = canonicalManualUrl('HTTPS://BÜCHER.example.org.:443/a/../ä?b=1&a=2&a=1#heading');
  expect(canonical).toBe('https://xn--bcher-kva.example.org/%C3%A4?b=1&a=2&a=1');
  expect(canonicalManualUrl(canonical)).toBe(canonical);
  expect(canonicalManualUrl('http://example.org')).toBe('http://example.org/');
});

it.each([
  'http:example.org', 'https:///example.org', 'ftp://example.org/', 'https://user:pass@example.org/',
  'https://@example.org/', 'http://127.1/', 'http://[::1]/', 'http://localhost/', 'http://service.internal/',
  'https://example.org\\path', ' https://example.org/', 'https://exam\nple.org/', 'https://example.org/%gg',
  'https://example.org:9000/', 'https://example.org/' + 'a'.repeat(4000), 'https://example.org/' + 'ä'.repeat(1000),
])('rejects malformed, non-public or oversized input: %.80s', (url) => {
  expect(() => canonicalManualUrl(url)).toThrow();
});
