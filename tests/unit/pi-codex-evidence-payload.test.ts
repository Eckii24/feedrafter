import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { expect, it, vi } from 'vitest';
import { createPiCodexGenerator } from '../../src/server/kernel/ai/pi/runtime.js';
import { UsageService } from '../../src/server/kernel/ai/usage-service.js';
import { evidenceWirePayload, validEvidencePayload } from '../../src/server/kernel/ai/pi/evidence-output.js';
import type { UsageAdmissionPort } from '../../src/server/kernel/ai/usage-port.js';

it('constructs a strict required single evidence tool before any network send', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-evidence-'));
  const token = `fixture.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture' } })).toString('base64url')}.fixture`;
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ 'openai-codex': { type: 'oauth', access: token, refresh: 'fixture', expires: Date.now() + 3600000, accountId: 'fixture' } }));
  const create = ModelRuntime.create.bind(ModelRuntime);
  vi.spyOn(ModelRuntime, 'create').mockImplementation(options => create({ ...options, authPath: join(dir, 'auth.json') }));
  const stream = ModelRuntime.prototype.stream; let payload: Record<string, unknown> | undefined; let guardAccepted = false;
  vi.spyOn(ModelRuntime.prototype, 'stream').mockImplementation(function (this: ModelRuntime, model, context, options) {
    return stream.call(this, model, context, { ...options, onPayload(value, model) { payload = value as Record<string, unknown>; options?.onPayload?.(value, model); guardAccepted = true; throw new Error('stop before network'); } });
  });
  const port: UsageAdmissionPort = {
    async recover() { return 0; }, async withOwner(signal, action) { return action({ token: 'owner', signal }); },
    async reserve(owner, intent) { return { admitted: true, reservation: { id: 'r', ownerToken: owner.token, bucket: intent.bucket, dayUtc: '2026-01-01' } }; },
    async settle() { return 'settled'; },
  };
  try {
    const model = { provider: 'openai-codex', model: 'gpt-6-luna' };
    const generator = await createPiCodexGenerator(new UsageService(port), [{ role: 'context_reduction', primary: model, fallback: null }]);
    await expect(generator.generate({ model, role: 'context_reduction', system: 'system', user: 'user', output: 'score-evidence-v1' }, { bucket: 'automatic', signal: new AbortController().signal })).rejects.toMatchObject({ kind: 'uncertain' });
    expect(JSON.stringify(payload)).toBe(JSON.stringify(evidenceWirePayload({ model, system: 'system', user: 'user' })));
    expect(payload!.tool_choice).toBe('required');
    expect((payload!.input as { tools: unknown[] }[])[0]).toMatchObject({ type: 'additional_tools', tools: [expect.objectContaining({ type: 'function', name: 'submit_score_evidence', strict: true })] });
    expect(validEvidencePayload(payload!)).toBe(true);
    expect((payload!.input as { tools: unknown[] }[])[0]!.tools).toHaveLength(1);
    expect(guardAccepted).toBe(true);
    for (const system of ['system', 'Repair evidence. invalid_json: Response was not valid JSON. system']) {
      const base = { model, role: 'context_reduction' as const, system, user: '😀"\\\n', output: 'score-evidence-v1' as const };
      const bytes = Buffer.byteLength(JSON.stringify(evidenceWirePayload(base)));
      for (const target of [20000, 20001]) {
        const request = { ...base, user: base.user + 'x'.repeat(target - bytes) };
        guardAccepted = false; payload = undefined;
        await expect(generator.generate(request, { bucket: 'automatic', signal: new AbortController().signal })).rejects.toMatchObject({ kind: 'uncertain' });
        expect(Buffer.byteLength(JSON.stringify(payload))).toBe(target);
        expect(JSON.stringify(payload)).toBe(JSON.stringify(evidenceWirePayload(request)));
        expect(guardAccepted).toBe(target === 20000);
      }
    }
  } finally { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); }
});
