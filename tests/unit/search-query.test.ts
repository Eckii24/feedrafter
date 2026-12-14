import { describe, expect, it } from 'vitest';
import { searchQuery } from '../../src/server/modules/reader/infra/reader-query.js';

describe('full-text search query', () => {
  it('requires every word as a prefix and excludes -words', () => {
    expect(searchQuery('Datenbank Sicherung')).toBe('datenbank:* & sicherung:*');
    expect(searchQuery('kubernetes -helm')).toBe('kubernetes:* & !helm');
    expect(searchQuery('Größe ÄRGER')).toBe('größe:* & ärger:*');
  });
  it('lets only word characters through, so tsquery syntax cannot be injected', () => {
    expect(searchQuery("a & b | !c:* ('d')")).toBe('a:* & b:* & c:* & d:*');
    expect(searchQuery('!!! ---')).toBeNull();
    expect(searchQuery('-nur')).toBeNull();
    expect(searchQuery(Array.from({ length: 30 }, (_, i) => `w${i}`).join(' '))!.split(' & ')).toHaveLength(20);
  });
});
