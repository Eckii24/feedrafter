import { Type } from 'typebox';
import { isDeepStrictEqual } from 'node:util';

const item = Type.Object({ questionIndex: Type.Literal(0), polarity: Type.Union([Type.Literal('support'), Type.Literal('counter'), Type.Literal('uncertain')]), text: Type.String(), passageIds: Type.Array(Type.String()) }, { additionalProperties: false });
export const evidenceTool = {
  name: 'submit_score_evidence',
  description: 'Submit selected evidence referencing the supplied passages.',
  parameters: Type.Object({ items: Type.Array(item) }, { additionalProperties: false }),
  constrainedSampling: { type: 'json_schema' as const, strict: 'require' as const },
};

// Mirrors the pinned Pi Codex envelope. Runtime compares this with Pi's actual
// onPayload before dispatch, so an SDK change fails closed rather than undercounts.
export function evidenceWirePayload(request: { model: { model: string }; system: string; user: string }) {
  return { model: request.model.model, store: false, stream: true, instructions: request.system, input: [{ type: 'additional_tools', role: 'developer', tools: [{ type: 'function', name: evidenceTool.name, description: evidenceTool.description, parameters: evidenceTool.parameters, strict: true }] }, { role: 'user', content: [{ type: 'input_text', text: request.user }] }], text: { verbosity: 'low' }, include: ['reasoning.encrypted_content'], tool_choice: 'required', parallel_tool_calls: true, reasoning: { effort: 'none' } };
}

export function validEvidencePayload(raw: Record<string, unknown>): boolean {
  const expected = { type: 'function', name: evidenceTool.name, description: evidenceTool.description, parameters: JSON.parse(JSON.stringify(evidenceTool.parameters)), strict: true };
  if (raw.tool_choice !== 'required' || raw.parallel_tool_calls !== true || !Array.isArray(raw.input)) return false;
  const declarations = raw.input.filter((item: unknown) => item && typeof item === 'object' && (item as Record<string, unknown>).type === 'additional_tools') as Record<string, unknown>[];
  const tools = raw.tools === undefined && declarations.length === 1 && declarations[0]?.role === 'developer' ? declarations[0].tools : declarations.length === 0 ? raw.tools : undefined;
  return Array.isArray(tools) && tools.length === 1 && isDeepStrictEqual(tools[0], expected);
}

export function evidenceToolText(content: unknown, stopReason: unknown): string | null {
  if (!Array.isArray(content) || stopReason !== 'toolUse') return null;
  const calls = content.filter(item => item?.type === 'toolCall');
  if (calls.length !== 1 || content.some(item => item?.type !== 'toolCall' && item?.type !== 'thinking')) return null;
  const call = calls[0];
  if (call.name !== evidenceTool.name || typeof call.id !== 'string' || !call.id || Object.keys(call).some(key => !['type', 'id', 'name', 'arguments'].includes(key)) || !call.arguments || typeof call.arguments !== 'object' || Array.isArray(call.arguments)) return null;
  try { return JSON.stringify(call.arguments); } catch { return null; }
}
