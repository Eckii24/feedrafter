import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { expect, it, vi } from 'vitest';
import { createPiCodexGenerator } from '../../src/server/kernel/ai/pi/runtime.js';
import { UsageService } from '../../src/server/kernel/ai/usage-service.js';
import type { UsageAdmissionPort } from '../../src/server/kernel/ai/usage-port.js';

const fixture = vi.hoisted(() => ({ body: '', sends: 0 }));
vi.mock('../../src/server/kernel/ai/pi/single-send-transport.js', () => ({ createSingleSendFetch: () => Object.assign(async () => { fixture.sends++; return new Response(fixture.body, { status: 200, headers: { 'content-type': 'text/event-stream' } }); }, { bodyCompleted: true }) }));
const event = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
const call = (name = 'submit_score_evidence', args = '{"items":[]}') => ({ type: 'function_call', id: 'fc_1', call_id: 'call_1', name, arguments: args });
const stream = (item: ReturnType<typeof call> & { status?: unknown }, done = true) => event({ type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } }) + (done ? event({ type: 'response.output_item.done', output_index: 0, item }) : '') + event({ type: 'response.done', response: { status: 'completed', usage: { input_tokens: 3, output_tokens: 2 } } });

it('accepts only a completed exact wire tool call through admitted generation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-evidence-wire-'));
  const token = `fixture.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture' } })).toString('base64url')}.fixture`;
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ 'openai-codex': { type: 'oauth', access: token, refresh: 'fixture', expires: Date.now() + 3600000, accountId: 'fixture' } }));
  const create = ModelRuntime.create.bind(ModelRuntime); vi.spyOn(ModelRuntime, 'create').mockImplementation(options => create({ ...options, authPath: join(dir, 'auth.json') }));
  const settlements: unknown[] = [];
  const port: UsageAdmissionPort = { async recover() { return 0; }, async withOwner(signal, action) { return action({ token: 'owner', signal }); }, async reserve(owner, intent) { return { admitted: true, reservation: { id: 'r', ownerToken: owner.token, bucket: intent.bucket, dayUtc: '2026-01-01' } }; }, async settle(_owner, _reservation, terminal) { settlements.push(terminal); return 'settled'; } };
  try {
    const model = { provider: 'openai-codex', model: 'gpt-6-luna' };
    const generator = await createPiCodexGenerator(new UsageService(port), [{ role: 'context_reduction', primary: model, fallback: null }]);
    const request = { model, role: 'context_reduction' as const, system: 'system', user: 'user', output: 'score-evidence-v1' as const };
    const scope = { bucket: 'automatic' as const, signal: new AbortController().signal };
    fixture.body = stream(call());
    expect(await generator.generate(request, scope)).toMatchObject({ kind: 'completed', value: { text: '{"items":[]}', usage: { inputTokens: 3, outputTokens: 2 } } });
    // The pinned OpenAI SDK marks status optional; an omitted value remains valid.
    fixture.body = stream({ ...call(), status: 'completed' });
    expect(await generator.generate(request, scope)).toMatchObject({ kind: 'completed' });
    const first = call(); const second = { ...call(), id: 'fc_2', call_id: 'call_2' };
    const multiple = event({ type: 'response.output_item.added', output_index: 0, item: { ...first, arguments: '' } }) + event({ type: 'response.output_item.done', output_index: 0, item: first }) + event({ type: 'response.output_item.added', output_index: 1, item: { ...second, arguments: '' } }) + event({ type: 'response.output_item.done', output_index: 1, item: second }) + event({ type: 'response.done', response: { status: 'completed' } });
    for (const bad of [stream(call('unknown')), stream(call(), false), stream(call('submit_score_evidence', '{')), stream({ ...call(), status: 'incomplete' }), stream({ ...call(), status: 'in_progress' }), stream({ ...call(), status: null }), multiple]) {
      fixture.body = bad;
      await expect(generator.generate(request, scope)).rejects.toMatchObject({ kind: 'uncertain' });
    }
    expect(fixture.sends).toBe(9); expect(settlements).toHaveLength(9);
    expect(settlements[0]).toMatchObject({ status: 'succeeded', inputTokens: 3, outputTokens: 2 });
    expect(settlements[5]).toMatchObject({ status: 'uncertain', inputTokens: 3, outputTokens: 2 });
  } finally { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); }
});
