import { Injectable } from '@nestjs/common';
import { StepCondition } from './workflow.types';
import { getByPath } from './template-resolver';

/**
 * Evaluates a CONDITION step's structured comparator against a prior step's
 * output. Deliberately not a general expression language — no eval, no
 * dynamic code execution, just a fixed operator set over a safe
 * property-path lookup.
 */
@Injectable()
export class ConditionEvaluator {
  evaluate(condition: StepCondition, sourceOutput: unknown): boolean {
    const actual = getByPath(sourceOutput, condition.field);
    const expected = condition.value;

    switch (condition.operator) {
      case 'eq':
        return actual === expected;
      case 'neq':
        return actual !== expected;
      case 'gt':
        return typeof actual === 'number' && typeof expected === 'number' && actual > expected;
      case 'lt':
        return typeof actual === 'number' && typeof expected === 'number' && actual < expected;
      case 'gte':
        return typeof actual === 'number' && typeof expected === 'number' && actual >= expected;
      case 'lte':
        return typeof actual === 'number' && typeof expected === 'number' && actual <= expected;
      case 'contains':
        if (typeof actual === 'string' && typeof expected === 'string') return actual.includes(expected);
        if (Array.isArray(actual)) return actual.includes(expected);
        return false;
      default:
        return false;
    }
  }
}
