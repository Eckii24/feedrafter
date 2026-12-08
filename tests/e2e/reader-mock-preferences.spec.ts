import { expect, test, type Page } from '@playwright/test';
import { article, fallbackCategory, mockReader, uuid } from '../helpers/reader-mock';

type Target = { type: string; id: string; detached: boolean; value: number | null; preference: number; signals: number };
type Body = { targets: Target[]; articleVote: { value: number; votedAt: string } | null; hasFeedback: boolean; truncated: boolean; items: { id: string; articleId: string; value: number; preference: number; signals: number; contribution: number }[] };

/** Self-test of the shared reader mock's feedback, preference-list and vote-list endpoints (the UI builds on them). */
const call = (page: Page, method: string, path: string, body?: unknown) => page.evaluate(async ([m, p, b]) => {
  const response = await fetch(p as string, { method: m as string, headers: { 'content-type': 'application/json' }, ...(b === undefined ? {} : { body: JSON.stringify(b) }) });
  return { status: response.status, body: await response.json() as Body };
}, [method, path, body] as const);

test('the mock lists category targets, keeps votes and preferences consistent and serves vote lists', async ({ page }) => {
  const first = uuid(1);
  const state = await mockReader(page, [article(1, { title: 'Erster' }), article(2, { title: 'Zweiter' }), article(3, { title: 'Ohne Kategorie', category: null }), article(4, { title: 'Auffangkategorie', category: fallbackCategory })]);
  await page.goto('/');
  const technik = uuid(301);
  const targets = async (id = first) => (await call(page, 'GET', `/api/v1/articles/${id}/feedback`)).body.targets;
  expect((await targets()).map(t => [t.type, t.detached, t.value])).toEqual([['category', false, null], ['source', false, null]]);
  expect((await targets(uuid(3))).map(t => t.type)).toEqual(['source']);
  // The fallback category is never a target, has no preference entry and takes no offset or votes.
  expect((await targets(uuid(4))).map(t => t.type)).toEqual(['source']);
  state.categories.unshift({ id: fallbackCategory.id, label: fallbackCategory.label, archivedAt: null });
  expect((await call(page, 'GET', '/api/v1/preferences/categories')).body.items.map(item => item.id)).not.toContain(fallbackCategory.id);
  expect((await call(page, 'PATCH', `/api/v1/categories/${fallbackCategory.id}/preference`, { manualOffset: 1 })).status).toBe(404);
  expect((await call(page, 'GET', `/api/v1/preferences/categories/${fallbackCategory.id}/votes`)).status).toBe(404);

  const voted = await call(page, 'POST', `/api/v1/articles/${first}/feedback`, { value: 1, targets: [{ type: 'category', id: technik }] });
  expect(voted.status).toBe(200);
  expect(voted.body.targets[0]).toMatchObject({ type: 'category', id: technik, value: 1, votedAt: expect.any(String) });
  // The only category with evidence is the average.
  expect(voted.body.targets[0]).toMatchObject({ preference: 0, signals: 1 });
  expect((await call(page, 'GET', `/api/v1/articles/${first}`)).body.hasFeedback).toBe(true);
  expect((await call(page, 'POST', `/api/v1/articles/${first}/feedback`, { value: 1, targets: [{ type: 'category', id: uuid(302) }] })).status).toBe(400);
  state.votes.push({ articleId: uuid(2), type: 'category', targetId: technik, value: -1, votedAt: new Date(Date.now() - 90 * 86_400_000).toISOString() });
  expect((await call(page, 'PATCH', `/api/v1/categories/${technik}/preference`, { manualOffset: 0.5 })).body).toEqual({ id: technik, manualOffset: 0.5 });
  expect((await call(page, 'PATCH', `/api/v1/categories/${uuid(999)}/preference`, { manualOffset: 1 })).status).toBe(404);

  const list = (await call(page, 'GET', '/api/v1/preferences/categories?query=tech')).body;
  // Offset (+0.5 own votes) and +1 now outweigh the older −1: above the vote-only average, the only positive category.
  expect(list).toMatchObject({ halfLifeDays: 90, nextCursor: null, items: [{ id: technik, label: 'Technik', manualOffset: 0.5, positive: 1, negative: 1, preference: 1, signals: 2 }] });
  const votes = (await call(page, 'GET', `/api/v1/preferences/categories/${technik}/votes`)).body;
  expect(votes).toMatchObject({ truncated: false, items: [{ articleId: first, title: 'Erster', value: 1 }, { articleId: uuid(2), title: 'Zweiter', value: -1 }] });
  expect(votes.items[1]!.contribution).toBeCloseTo(-2.5, 3);
  expect((await call(page, 'GET', `/api/v1/preferences/categories/${uuid(999)}/votes`)).status).toBe(404);

  // The article moves on: the category vote stays listed as detached, then is removed.
  await call(page, 'PATCH', `/api/v1/articles/${first}/category`, { categoryId: uuid(302) });
  expect((await targets()).map(t => [t.type, t.id, t.detached, t.value])).toEqual([['category', uuid(302), false, null], ['category', technik, true, 1], ['source', uuid(401), false, null]]);
  expect((await call(page, 'DELETE', `/api/v1/articles/${first}/feedback/categories/${technik}`)).body).toEqual({ ok: true });
  expect((await targets()).some(t => t.id === technik)).toBe(false);
  expect((await call(page, 'GET', `/api/v1/articles/${first}`)).body.hasFeedback).toBe(false);

  // The article vote counts as feedback and is part of the feedback state.
  const up = await call(page, 'PUT', `/api/v1/articles/${first}/vote`, { value: 1 });
  expect(up.body.articleVote).toMatchObject({ value: 1, votedAt: expect.any(String) });
  expect((await call(page, 'GET', `/api/v1/articles/${first}`)).body.hasFeedback).toBe(true);
  expect((await call(page, 'GET', `/api/v1/articles/${first}/feedback`)).body.articleVote).toMatchObject({ value: 1 });
  expect((await call(page, 'DELETE', `/api/v1/articles/${first}/vote`, {})).body.articleVote).toBeNull();
  expect((await call(page, 'GET', `/api/v1/articles/${first}`)).body.hasFeedback).toBe(false);
});
