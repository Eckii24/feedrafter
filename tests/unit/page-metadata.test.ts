import { describe, expect, it } from 'vitest';
import { parsePageMetadata, siteHost } from '../../src/server/modules/feeds/application/page-metadata.js';

describe('page metadata', () => {
  it('prefers og tags, resolves icons against the page and orders them', () => {
    const html = `<html><head><title>  Fallback   Titel </title><meta property="og:title" content="Echter Titel"><meta property="og:site_name" content="heise online">
      <link rel="apple-touch-icon" href="/apple.png"><link rel="icon" sizes="192x192" href="/big.png"><link rel="shortcut icon" href="https://cdn.example/fav.ico">
      <link rel="icon" href="javascript:alert(1)"><script>document.title='x'</script></head><body></body></html>`;
    expect(parsePageMetadata(html, 'https://www.heise.de/news/x.html')).toEqual({ title: 'Echter Titel', siteName: 'heise online',
      iconUrls: ['https://cdn.example/fav.ico', 'https://www.heise.de/big.png', 'https://www.heise.de/apple.png', 'https://www.heise.de/favicon.ico'], publishedAt: null });
  });
  it('falls back to <title> and /favicon.ico', () => {
    expect(parsePageMetadata('<title>Nur   Titel</title>', 'https://blog.example.org/a')).toEqual({ title: 'Nur Titel', siteName: null, iconUrls: ['https://blog.example.org/favicon.ico'], publishedAt: null });
    expect(siteHost('https://WWW.Example.org./x')).toBe('example.org');
  });
});

describe('publication date', () => {
  const date = (head: string) => parsePageMetadata(`<html><head>${head}</head><body></body></html>`, 'https://example.org/a').publishedAt?.toISOString() ?? null;
  it('reads article tags, microdata, JSON-LD (also in @graph) and inline JSON, in that order', () => {
    expect(date('<meta property="article:published_time" content="2025-03-04T10:00:00+01:00"><meta itemprop="datePublished" content="2020-01-01">')).toBe('2025-03-04T09:00:00.000Z');
    expect(date('<meta itemprop="datePublished" content="2024-11-02">')).toBe('2024-11-02T00:00:00.000Z');
    expect(date('<script type="application/ld+json">{"@graph":[{"@type":"WebPage"},{"@type":"NewsArticle","datePublished":"2023-05-06T07:08:09Z"}]}</script>')).toBe('2023-05-06T07:08:09.000Z');
    expect(date('<script type="application/ld+json">{broken</script><meta name="date" content="2022-02-02">')).toBe('2022-02-02T00:00:00.000Z');
    expect(date('<script>var x = {"publishDate":"2021-12-24T18:00:00-08:00"};</script>')).toBe('2021-12-25T02:00:00.000Z');
  });
  it('ignores implausible or missing dates', () => {
    expect(date('<meta name="date" content="1970-01-01">')).toBeNull();
    expect(date('<meta name="date" content="2999-01-01">')).toBeNull();
    expect(date('<meta name="date" content="gestern">')).toBeNull();
    expect(date('<time datetime="2020-01-01">Kommentar</time>')).toBeNull();
  });
});
