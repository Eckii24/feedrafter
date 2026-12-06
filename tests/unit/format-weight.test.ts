import { describe, expect, it } from 'vitest';
import { signedContribution, signedWeight } from '../../src/web/format.js';

describe('signed weights', () => {
  it('shows one German decimal with an explicit sign', () => {
    expect(signedWeight(1.84)).toBe('+1,8');
    expect(signedWeight(1)).toBe('+1');
    expect(signedWeight(-0.5)).toBe('−0,5');
  });
  it('shows no sign when the value rounds to zero', () => {
    expect(signedWeight(0)).toBe('0');
    expect(signedWeight(0.04)).toBe('0');
    expect(signedWeight(-0.04)).toBe('0');
  });
  it('shows contributions with two decimals', () => {
    expect(signedContribution(0.5)).toBe('+0,50');
    expect(signedContribution(-0.25)).toBe('−0,25');
    expect(signedContribution(0)).toBe('0,00');
  });
});
