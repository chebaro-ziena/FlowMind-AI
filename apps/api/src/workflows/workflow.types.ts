import { PermissionKey } from '../common/permissions';

export type ConditionOperator = 'eq' | 'neq' | 'gt' | 'lt' | 'gte' | 'lte' | 'contains';

/** No eval/dynamic code: a structured comparator evaluated by condition-evaluator.ts via safe property-path lookup. */
export interface StepCondition {
  /** Dot-path into the referenced step's output, e.g. "result.count". */
  field: string;
  operator: ConditionOperator;
  value: unknown;
}

interface BaseStepDefinition {
  /** Unique within the workflow definition. */
  id: string;
  /** Human-readable label, optional. */
  name?: string;
}

export interface ToolStepDefinition extends BaseStepDefinition {
  type: 'TOOL';
  toolName: string;
  /**
   * Static JSON input, optionally containing "{{steps.<id>.output...path}}"
   * placeholders resolved from earlier steps' outputs at run time (see
   * template-resolver.ts). Never a code expression.
   */
  input: Record<string, unknown>;
  /** Next step id, or omitted to end the workflow on this branch. */
  next?: string;
}

export interface AiStepDefinition extends BaseStepDefinition {
  type: 'AI';
  /** May contain the same "{{steps.<id>.output...path}}" placeholders as a TOOL step's input. */
  prompt: string;
  /** When true, the step reuses AgentService (tool-calling + RAG) instead of a plain completion. */
  useKnowledgeBase?: boolean;
  next?: string;
}

export interface ConditionStepDefinition extends BaseStepDefinition {
  type: 'CONDITION';
  /** Step id whose output the condition is evaluated against. Must be an earlier step. */
  sourceStepId: string;
  condition: StepCondition;
  onTrue?: string;
  onFalse?: string;
}

export interface ApprovalStepDefinition extends BaseStepDefinition {
  type: 'APPROVAL';
  title: string;
  description?: string;
  /** Exactly one of assignedToUserId/assignedRole must be set; validated against real org membership at EXECUTION time (see workflow-executor.service.ts), not definition time. */
  assignedToUserId?: string;
  assignedRole?: string;
  approvedNextStep?: string;
  rejectedNextStep?: string;
  /** Milliseconds after creation until the request auto-expires on next access. */
  expiresInMs?: number;
}

export type StepDefinition = ToolStepDefinition | AiStepDefinition | ConditionStepDefinition | ApprovalStepDefinition;

/** The full validated graph persisted as WorkflowDefinition.steps (JSON). */
export interface WorkflowDefinitionGraph {
  entry: string;
  steps: StepDefinition[];
}

export interface WorkflowExecutionContext {
  organizationId: string;
  userId: string;
  permissions: PermissionKey[];
}
