import { describe, expect, it } from 'vitest';
import { parsePageMetadata, siteHost } from '../../src/server/modules/feeds/application/page-metadata.js';

describe('page metadata', () => {
  it('prefers og tags, resolves icons against the page and orders them', () => {
    const html = `<html><head><title>  Fallback   Titel </title><meta property="og:title" content="Echter Titel"><meta property="og:site_name" content="heise online">
      <link rel="apple-touch-icon" href="/apple.png"><link rel="icon" sizes="192x192" href="/big.png"><link rel="shortcut icon" href="https://cdn.example/fav.ico">
      <link rel="icon" href="javascript:alert(1)"><script>document.title='x'</script></head><body></body></html>`;
    expect(parsePageMetadata(html, 'https://www.heise.de/news/x.html')).toEqual({ title: 'Echter Titel', siteName: 'heise online',
      iconUrls: ['https://cdn.example/fav.ico', 'https://www.heise.de/big.png', 'https://www.heise.de/apple.png', 'https://www.heise.de/favicon.ico'] });
  });
  it('falls back to <title> and /favicon.ico', () => {
    expect(parsePageMetadata('<title>Nur   Titel</title>', 'https://blog.example.org/a')).toEqual({ title: 'Nur Titel', siteName: null, iconUrls: ['https://blog.example.org/favicon.ico'] });
    expect(siteHost('https://WWW.Example.org./x')).toBe('example.org');
  });
});
