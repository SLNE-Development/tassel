import { describe, expect, it } from 'vitest';
import { buildParams, draftsOf, fieldsOf } from './params';

/** What the form holds for saved values must give the same values back. */
describe('the form for saved values', () => {
  const roundTrip = (command: string, params: Record<string, unknown>) => {
    const fields = fieldsOf(command);
    return buildParams(fields, draftsOf(fields, params));
  };

  it('gives numbers, text, lists and vectors back as they were', () => {
    const params = { type: 'cube', name: 'Block', position: [1, 2.5, -3], scale: [1, 1, 1] };
    expect(roundTrip('scene.add_primitive', params)).toEqual(params);
  });

  it('gives nothing for a field that was left out', () => {
    expect(roundTrip('scene.add_primitive', { type: 'sphere' })).toEqual({ type: 'sphere' });
  });

  it('opens nothing for values the command does not have', () => {
    expect(draftsOf(fieldsOf('scene.add_primitive'), {})).toEqual({});
  });
});
