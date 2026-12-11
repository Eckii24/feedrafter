import { describe, expect, it } from 'vitest';
import { signalCount, signedContribution, signedPreference } from '../../src/web/lib/format.js';

describe('preferences and contributions', () => {
  it('shows a preference with two German decimals and an explicit sign', () => {
    expect(signedPreference(1)).toBe('+1,00');
    expect(signedPreference(0.333)).toBe('+0,33');
    expect(signedPreference(-0.5)).toBe('−0,50');
  });
  it('shows no sign when the preference rounds to zero', () => {
    expect(signedPreference(0)).toBe('0,00');
    expect(signedPreference(0.004)).toBe('0,00');
    expect(signedPreference(-0.004)).toBe('0,00');
  });
  it('counts signals in German', () => {
    expect(signalCount(0)).toBe('0 Signale');
    expect(signalCount(1)).toBe('1 Signal');
    expect(signalCount(4)).toBe('4 Signale');
  });
  it('shows contributions with two decimals', () => {
    expect(signedContribution(0.5)).toBe('+0,50');
    expect(signedContribution(-0.25)).toBe('−0,25');
    expect(signedContribution(0)).toBe('0,00');
  });
});
