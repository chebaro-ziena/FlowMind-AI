export const WORKFLOW_EXECUTION_QUEUE = 'workflow-execution';

export interface WorkflowExecutionJobPayload {
  executionId: string;
  organizationId: string;
}
