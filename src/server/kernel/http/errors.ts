/** A request the caller must fix (bad cursor, filter or parameter combination); the error handler answers 400 INVALID_REQUEST. */
export class InvalidRequest extends Error {}
