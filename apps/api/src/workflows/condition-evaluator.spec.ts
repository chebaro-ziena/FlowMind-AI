import { ConditionEvaluator } from './condition-evaluator';

describe('ConditionEvaluator', () => {
  const evaluator = new ConditionEvaluator();

  it('evaluates eq on a nested field', () => {
    expect(evaluator.evaluate({ field: 'a.b', operator: 'eq', value: 5 }, { a: { b: 5 } })).toBe(true);
    expect(evaluator.evaluate({ field: 'a.b', operator: 'eq', value: 5 }, { a: { b: 6 } })).toBe(false);
  });

  it('evaluates neq', () => {
    expect(evaluator.evaluate({ field: 'x', operator: 'neq', value: 1 }, { x: 2 })).toBe(true);
  });

  it.each([
    ['gt', 5, 3, true],
    ['gt', 3, 5, false],
    ['lt', 3, 5, true],
    ['gte', 5, 5, true],
    ['lte', 5, 5, true],
  ] as const)('evaluates numeric operator %s', (operator, actual, value, expected) => {
    expect(evaluator.evaluate({ field: 'x', operator, value }, { x: actual })).toBe(expected);
  });

  it('numeric operators are false for non-numeric values (no coercion)', () => {
    expect(evaluator.evaluate({ field: 'x', operator: 'gt', value: 5 }, { x: 'nope' })).toBe(false);
  });

  it('evaluates contains on a string', () => {
    expect(evaluator.evaluate({ field: 'x', operator: 'contains', value: 'lo' }, { x: 'hello' })).toBe(true);
  });

  it('evaluates contains on an array', () => {
    expect(evaluator.evaluate({ field: 'x', operator: 'contains', value: 2 }, { x: [1, 2, 3] })).toBe(true);
  });

  it('returns false for a missing field path', () => {
    expect(evaluator.evaluate({ field: 'a.b.c', operator: 'eq', value: 1 }, { a: {} })).toBe(false);
  });
});
