import { Type, type Static } from 'typebox';
import { SIGNAL_WEIGHT_KEYS } from './preferences.js';

const signal = Type.Union(([...SIGNAL_WEIGHT_KEYS, 'neutral'] as const).map(key => Type.Literal(key)));
export type PreferenceSignal = Static<typeof signal>;
const nullableNumber = Type.Union([Type.Number(), Type.Null()]);
export const preferenceExplanationSchema = Type.Object({
  preference: Type.Number(), asOf: Type.String({ format: 'date-time' }), halfLifeDays: Type.Number(),
  baseline: Type.Number(), smoothedRate: nullableNumber, deviation: nullableNumber,
  signalTotal: Type.Number(), exposure: Type.Number(), manualOffset: Type.Number(), offsetContribution: Type.Number(), smoothing: Type.Number(),
  signals: Type.Array(Type.Object({ signal, count: Type.Integer(), contribution: Type.Number(), exposure: Type.Number() })),
  articles: Type.Array(Type.Object({
    articleId: Type.String({ format: 'uuid' }), title: Type.Union([Type.String(), Type.Null()]), signal,
    at: Type.String({ format: 'date-time' }), value: Type.Number(), decay: Type.Number(), contribution: Type.Number(),
  })),
  truncated: Type.Boolean(),
});
export type PreferenceExplanation = Static<typeof preferenceExplanationSchema>;
