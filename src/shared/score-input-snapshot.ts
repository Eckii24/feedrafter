import { Type, type Static } from 'typebox';

export const maxScoreSnapshotTags = 12;
export const maxScoreSnapshotLabelLength = 120;

const preferenceFields = {
  preference: Type.Number({ minimum: -1, maximum: 1 }),
  signals: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
};
const weight = Type.Union([Type.Object(preferenceFields, { additionalProperties: false }), Type.Null()]);
const label = Type.String({ maxLength: maxScoreSnapshotLabelLength });

/** Metadata from the successful model request. Omitted fields were not requested; null means requested but unavailable. */
export const scoreInputSnapshotSchema = Type.Object({
  version: Type.Literal(1),
  mode: Type.Union([Type.Literal('classifier'), Type.Literal('generator')]),
  titleIncluded: Type.Boolean(),
  contentIncluded: Type.Boolean(),
  category: Type.Optional(Type.Union([label, Type.Null()])),
  categoryWeight: Type.Optional(weight),
  sourceWeight: Type.Optional(weight),
  tagWeights: Type.Optional(Type.Object({
    total: Type.Integer({ minimum: 0, maximum: 4294967295 }),
    items: Type.Array(Type.Object({ tag: label, ...preferenceFields }, { additionalProperties: false }), { maxItems: maxScoreSnapshotTags }),
  }, { additionalProperties: false })),
}, { additionalProperties: false });

export type ScoreInputSnapshot = Static<typeof scoreInputSnapshotSchema>;
