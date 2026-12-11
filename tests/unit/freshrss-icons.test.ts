import { describe, expect, it } from 'vitest';
import { FreshRssClient } from '../../src/server/modules/feeds/infra/freshrss/client.js';
import { fetchFreshRssIcon, ICON_MAX_BYTES, iconKeyFromAdvertisedUrl, iconUrlFor, isIconKey } from '../../src/server/modules/feeds/infra/freshrss/icons.js';
import { parseSubscriptions } from '../../src/server/modules/feeds/infra/freshrss/schemas.js';

const baseUrl = 'https://reader.example/api/greader.php';
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

describe('FreshRSS icon keys', () => {
  it.each(['0a1b2c3d', 'ABCDEF0123456789abcdef0123456789', 'a'.repeat(64)])('accepts hex key %s', key => expect(isIconKey(key)).toBe(true));
  it.each(['', 'abc12', 'a'.repeat(65), '../etc/passwd', 'abcdef/..', 'abcdefg1', 'abcdef12&x=1', 'abcdef12\n', 5, null])('rejects key %j', key => expect(isIconKey(key)).toBe(false));

  it.each([
    ['https://reader.example/f.php?h=0a1b2c3d', '0a1b2c3d'],
    ['https://public.example/sub/f.php?h=ABCDEF12', 'ABCDEF12'],
    ['http://other.example:8080/f.php?h=0a1b2c3d&x=1', '0a1b2c3d'],
  ])('extracts the hash from advertised %s', (url, key) => expect(iconKeyFromAdvertisedUrl(url)).toBe(key));

  it.each([
    'https://reader.example/favicon.ico?h=0a1b2c3d',
    'https://reader.example/f.php',
    'https://reader.example/f.php?h=',
    'https://reader.example/f.php?h=nothex!!',
    'https://reader.example/f.php?h=0a1b2c3d&h=1b2c3d4e',
    'https://reader.example/f.php?h=0a1b2c3d%2F..',
    'https://reader.example/f.php.evil?h=0a1b2c3d',
    '/f.php?h=0a1b2c3d',
    'javascript:alert(1)//f.php?h=0a1b2c3d',
    'file:///f.php?h=0a1b2c3d',
    undefined, null, 7, '',
  ])('ignores advertised icon %j', url => expect(iconKeyFromAdvertisedUrl(url)).toBeNull());
});

describe('FreshRSS icon URL', () => {
  it.each([
    ['https://reader.example/api/greader.php', 'https://reader.example/f.php?h=0a1b2c3d'],
    ['https://reader.example/api/greader.php/', 'https://reader.example/f.php?h=0a1b2c3d'],
    ['http://10.0.0.5:8080/freshrss/api/greader.php', 'http://10.0.0.5:8080/freshrss/f.php?h=0a1b2c3d'],
  ])('is built on the configured host from %s', (base, expected) => expect(iconUrlFor(base, '0a1b2c3d').href).toBe(expected));

  it.each(['0a1b', '../x', 'abcdef12&h=2'])('refuses key %s', key => expect(() => iconUrlFor(baseUrl, key)).toThrow());
  it('refuses a base URL that is not the greader endpoint', () => expect(() => iconUrlFor('https://reader.example/', '0a1b2c3d')).toThrow());
});

describe('FreshRSS subscriptions', () => {
  const advertised = (hash: string) => `https://public.example/f.php?h=${hash}`;
  it('parses feeds and keeps only validated icon hashes, never the advertised URL', () => {
    const items = parseSubscriptions(JSON.stringify({ subscriptions: [
      { id: 'feed/1', title: 'One', iconUrl: advertised('0a1b2c3d'), url: 'https://one.example/rss' },
      { id: 'feed/2', title: '  ', iconUrl: 'https://evil.example/steal.png' },
      { id: 'feed/3', iconUrl: advertised('bad!') },
    ] }));
    expect(items).toEqual([
      { feedId: 'feed/1', title: 'One', iconKey: '0a1b2c3d' },
      { feedId: 'feed/2', title: null, iconKey: null },
      { feedId: 'feed/3', title: null, iconKey: null },
    ]);
  });

  it.each([
    '[]', '{"subscriptions":"x"}', '{}', 'not json',
    '{"subscriptions":[{"title":"no id"}]}',
    '{"subscriptions":[{"id":""}]}',
    '{"subscriptions":[{"id":"feed/1","title":5}]}',
    '{"subscriptions":["feed/1"]}',
    '{"subscriptions":[{"id":"feed/1"},{"id":"feed/1"}]}',
  ])('rejects malformed response %s', text => expect(() => parseSubscriptions(text)).toThrow('Invalid FreshRSS response'));

  it('lists subscriptions read-only with the same auth, redirect and timeout discipline as other calls', async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const transport: typeof fetch = async (input, init = {}) => {
      requests.push({ url: String(input), init });
      return requests.length === 1 ? new Response('Auth=secret-token\n') : Response.json({ subscriptions: [{ id: 'feed/9', title: 'Nine', iconUrl: advertised('deadbeef') }] });
    };
    const client = new FreshRssClient({ baseUrl, email: 'u', password: 'p', transport });
    expect(await client.listSubscriptions()).toEqual([{ feedId: 'feed/9', title: 'Nine', iconKey: 'deadbeef' }]);
    expect(requests[1]?.url).toBe(`${baseUrl}/reader/api/0/subscription/list?output=json`);
    expect(requests[1]?.init.method).toBe('GET');
    expect(requests[1]?.init.redirect).toBe('error');
    expect(new Headers(requests[1]?.init.headers).get('Authorization')).toBe('GoogleLogin auth=secret-token');
  });

  it('fails without leaking a response body', async () => {
    const transport: typeof fetch = async input => String(input).endsWith('/ClientLogin') ? new Response('Auth=t\n') : new Response('secret body', { status: 500 });
    await expect(new FreshRssClient({ baseUrl, email: 'u', password: 'p', transport }).listSubscriptions()).rejects.toThrow('FreshRSS request failed');
  });
});

describe('FreshRSS icon fetch', () => {
  const reply = (body: BodyInit | null, type: string | null, status = 200) => async () => new Response(body, { status, ...(type ? { headers: { 'content-type': type } } : {}) });

  it('requests only the configured host without following redirects and returns the allowlisted bytes', async () => {
    const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
    const transport: typeof fetch = async (input, init) => { seen.push({ url: String(input), init }); return new Response(png, { headers: { 'content-type': 'image/PNG; charset=binary' } }); };
    const icon = await fetchFreshRssIcon(baseUrl, '0a1b2c3d', transport);
    expect(icon?.contentType).toBe('image/png');
    expect([...icon!.bytes]).toEqual([...png]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('https://reader.example/f.php?h=0a1b2c3d');
    expect(seen[0]?.init?.redirect).toBe('error');
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each(['image/png', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'])('allows %s', async type => {
    expect((await fetchFreshRssIcon(baseUrl, '0a1b2c3d', reply(png, type)))?.contentType).toBe(type);
  });

  it.each([
    ['text/html', '<script>alert(1)</script>'], ['application/octet-stream', 'x'], ['image/avif', 'x'], ['image/svg', 'x'], [null, 'x'],
  ])('rejects content type %s', async (type, body) => expect(await fetchFreshRssIcon(baseUrl, '0a1b2c3d', reply(body, type))).toBeNull());

  it('rejects errors, empty bodies, thrown transports and redirects', async () => {
    expect(await fetchFreshRssIcon(baseUrl, '0a1b2c3d', reply('x', 'image/png', 404))).toBeNull();
    expect(await fetchFreshRssIcon(baseUrl, '0a1b2c3d', reply(null, 'image/png'))).toBeNull();
    expect(await fetchFreshRssIcon(baseUrl, '0a1b2c3d', reply(new Uint8Array(), 'image/png'))).toBeNull();
    expect(await fetchFreshRssIcon(baseUrl, '0a1b2c3d', async () => { throw new TypeError('redirect'); })).toBeNull();
  });

  it('enforces the size cap on the stream and on a declared length', async () => {
    expect((await fetchFreshRssIcon(baseUrl, '0a1b2c3d', reply(new Uint8Array(ICON_MAX_BYTES), 'image/png')))?.bytes.length).toBe(ICON_MAX_BYTES);
    expect(await fetchFreshRssIcon(baseUrl, '0a1b2c3d', reply(new Uint8Array(ICON_MAX_BYTES + 1), 'image/png'))).toBeNull();
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({ pull(controller) { pulled++; controller.enqueue(new Uint8Array(64 * 1024)); } });
    expect(await fetchFreshRssIcon(baseUrl, '0a1b2c3d', reply(endless, 'image/png'))).toBeNull();
    expect(pulled).toBeLessThan(10);
    const declared: typeof fetch = async () => new Response(png, { headers: { 'content-type': 'image/png', 'content-length': String(ICON_MAX_BYTES + 1) } });
    expect(await fetchFreshRssIcon(baseUrl, '0a1b2c3d', declared)).toBeNull();
  });

  it('never calls the transport for an invalid key', async () => {
    let calls = 0;
    expect(await fetchFreshRssIcon(baseUrl, '../etc', async () => { calls++; return new Response(png); })).toBeNull();
    expect(calls).toBe(0);
  });
});
