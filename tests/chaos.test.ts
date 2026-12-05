import { describe, expect, it } from 'vitest';
import { runSeededChaos } from '../client/chaosRunner.js';

describe('Milestone 4 seeded chaos convergence', () => {
  it('converges two simulated devices against the reducer reference', () => {
    const result = runSeededChaos(417, 80);
    expect(result.operations).toBe(80);
    expect(result.delivered).toBeGreaterThanOrEqual(80);
    expect(result.dropped).toBeGreaterThanOrEqual(0);
    expect(result.converged).toBe(true);
    expect(result.deviceHash).toBe(result.referenceHash);
  });
});
