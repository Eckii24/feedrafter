import { describe, expect, it } from 'vitest';
import { ceilingsByBucket } from '../../src/server/kernel/config/config.js';
import { effectiveLimit } from '../../src/server/kernel/ai/usage.js';

describe('effectiveLimit', () => {
  it('uses the stricter of saved limit and server ceiling, and null on both sides is unlimited', () => {
    expect(effectiveLimit(null, null)).toBeNull();
    expect(effectiveLimit(250, null)).toBe(250);
    expect(effectiveLimit(null, 40)).toBe(40);
    expect(effectiveLimit(250, 40)).toBe(40);
    expect(effectiveLimit(10, 40)).toBe(10);
    expect(effectiveLimit(0, 40)).toBe(0);
    expect(effectiveLimit(40, 0)).toBe(0);
  });
});

describe('ceilingsByBucket', () => {
  it('has a daily ceiling only for the automatic bucket; the classifier never has one', () => {
    expect(ceilingsByBucket({ classifierConcurrency: 3, automaticDaily: 100, automaticConcurrency: 2 })).toEqual({ automatic: { daily: 100, concurrency: 2 }, classifier: { daily: null, concurrency: 3 } });
    expect(ceilingsByBucket({ classifierConcurrency: null, automaticDaily: null, automaticConcurrency: null })).toEqual({ automatic: { daily: null, concurrency: null }, classifier: { daily: null, concurrency: null } });
  });
});
