import { describe, expect, it } from 'vitest';
import { evidenceTool, evidenceToolText, validEvidencePayload } from '../../src/server/kernel/ai/pi/evidence-output.js';

describe('Codex evidence tool boundary', () => {
  const tool = { type: 'function', name: 'submit_score_evidence', description: evidenceTool.description, parameters: evidenceTool.parameters, strict: true };
  it('requires precisely the strict evidence tool and required choice', () => {
    const payload = { input: [], tools: [tool], tool_choice: 'required', parallel_tool_calls: true };
    expect(validEvidencePayload(payload)).toBe(true);
    expect(validEvidencePayload({ ...payload, tool_choice: 'auto' })).toBe(false);
    expect(validEvidencePayload({ ...payload, tools: [{ ...tool, strict: false }] })).toBe(false);
    expect(validEvidencePayload({ ...payload, tools: [tool, tool] })).toBe(false);
  });
  it('accepts one completed expected call and rejects unknown, multiple, or incomplete calls', () => {
    const call = { type: 'toolCall', id: 'call|fc_1', name: 'submit_score_evidence', arguments: { items: [] } };
    expect(evidenceToolText([call], 'toolUse')).toBe('{"items":[]}');
    expect(evidenceToolText([{ ...call, name: 'other' }], 'toolUse')).toBeNull();
    expect(evidenceToolText([call, call], 'toolUse')).toBeNull();
    expect(evidenceToolText([{ ...call, partialJson: '{' }], 'toolUse')).toBeNull();
    expect(evidenceToolText([call], 'stop')).toBeNull();
    expect(evidenceToolText([{ type: 'text', text: '{}' }], 'stop')).toBeNull();
  });
});
