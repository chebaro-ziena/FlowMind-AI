const TEMPLATE_PATTERN = /^\{\{\s*steps\.([a-zA-Z0-9_-]+)\.output(?:\.([a-zA-Z0-9_.-]+))?\s*\}\}$/;

/** Extracts the stepId referenced by a "{{steps.<id>.output...}}" placeholder string, or null if not a reference. */
export function extractStepReference(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = TEMPLATE_PATTERN.exec(value.trim());
  return match ? match[1] : null;
}

/** Collects every step-output reference found anywhere in a JSON-ish value (strings, nested objects/arrays). */
export function collectStepReferences(value: unknown): string[] {
  const refs: string[] = [];
  const visit = (node: unknown): void => {
    if (typeof node === 'string') {
      const ref = extractStepReference(node);
      if (ref) refs.push(ref);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (node && typeof node === 'object') {
      Object.values(node).forEach(visit);
    }
  };
  visit(value);
  return refs;
}

/** Safe property-path lookup — no eval, no dynamic code execution. */
export function getByPath(source: unknown, path: string): unknown {
  if (!path) return source;
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc === null || typeof acc !== 'object') return undefined;
    return (acc as Record<string, unknown>)[key];
  }, source);
}

/**
 * Resolves every "{{steps.<id>.output...path}}" placeholder in a JSON-ish
 * value against the given map of prior step outputs. A string that is
 * *only* a placeholder resolves to the referenced value's own type (object,
 * number, etc); a placeholder embedded in a larger string is stringified.
 */
export function resolveTemplates(value: unknown, stepOutputs: Record<string, unknown>): unknown {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const wholeMatch = TEMPLATE_PATTERN.exec(trimmed);
    if (wholeMatch && wholeMatch[0] === trimmed) {
      const [, stepId, path] = wholeMatch;
      const output = stepOutputs[stepId];
      return path ? getByPath(output, path) : output;
    }
    return value.replace(/\{\{\s*steps\.[a-zA-Z0-9_-]+\.output(?:\.[a-zA-Z0-9_.-]+)?\s*\}\}/g, (token) => {
      const ref = extractStepReference(token);
      if (!ref) return token;
      const innerMatch = TEMPLATE_PATTERN.exec(token.trim());
      const path = innerMatch?.[2];
      const resolved = path ? getByPath(stepOutputs[ref], path) : stepOutputs[ref];
      return typeof resolved === 'string' ? resolved : JSON.stringify(resolved);
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveTemplates(item, stepOutputs));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, val]) => [key, resolveTemplates(val, stepOutputs)]),
    );
  }
  return value;
}
