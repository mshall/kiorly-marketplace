import { automationPolicy, automationStudio } from '@kiorly/engines';
type DomainAction = automationPolicy.DomainAction;

/** The marketplace's first executable action: an internal ops task. R2, so it needs a named approval; undo is "cancel the task". It touches no patient data and calls no network. */
export const OPS_TASK_ACTION: DomainAction = {
  id: 'ops.task.create', domain: 'OPERATIONS', product: 'kiorex', title: 'Create an internal ops follow-up task',
  input: { title: { type: 'string', required: true, max: 200 } }, output: { taskId: { type: 'id', required: true } },
  requiredPermission: 'automation.run', risk: 'R2', maxAuthority: 'A3', requiresApproval: true, tenantScope: 'ORG', idempotency: 'KEY', sideEffect: 'INTERNAL_WRITE',
  externalDependency: null, compensation: { actionId: 'ops.task.cancel' },
};
export const OPS_TASK_CANCEL_ACTION: DomainAction = {
  id: 'ops.task.cancel', domain: 'OPERATIONS', product: 'kiorex', title: 'Cancel an internal ops task (compensation)',
  input: { taskId: { type: 'id', required: true } }, output: { ok: { type: 'boolean', required: true } },
  requiredPermission: 'automation.run', risk: 'R1', maxAuthority: 'A3', requiresApproval: false, tenantScope: 'ORG', idempotency: 'NATURAL', sideEffect: 'INTERNAL_WRITE',
  externalDependency: null, compensation: { reconcile: true },
};
export const ACTIONS: DomainAction[] = [OPS_TASK_ACTION, OPS_TASK_CANCEL_ACTION];

export const STALE_FOLLOWUP_WORKFLOW = {
  id: 'ops.stale_followup', version: 1, domain: 'OPERATIONS', product: 'kiorex', title: 'Follow up on a stale item', trigger: { eventType: 'ops.item.stale' }, riskTier: 'R2' as const, level: 'A3' as const,
  start: 'ap', maxSteps: 10, maxDurationMs: 3 * 86_400_000, maxCausationDepth: 2, cooldownMs: 0, lifecycle: 'ACTIVE' as const,
  steps: {
    ap: { id: 'ap', kind: 'wait_approval' as const, actionStepId: 'task', ttlMs: 24 * 3_600_000, next: 'task' },
    task: { id: 'task', kind: 'action' as const, actionId: 'ops.task.create', params: { title: '$data.title' }, next: 'end' },
    end: { id: 'end', kind: 'end' as const },
  },
};

export const STALE_FOLLOWUP_TEMPLATE: automationStudio.AutomationTemplate = {
  id: 'tpl.ops.stale_followup', version: 1, name: { en: 'Stale item follow-up', ar: 'متابعة العناصر المتأخرة' }, description: 'Creates one internal ops task after a named approver agrees.',
  product: 'kiorex', pack: 'operations', prerequisites: [], requiredIntegrations: [], config: [{ key: 'approvalTtlHours', type: 'number', min: 1, max: 72, default: 24 }],
  riskTier: 'R2', approvals: ['ops_admin'], expectedOutcomes: ['One ops task per approved stale item'], estimatedCostPerRunMicros: 0, workflowId: 'ops.stale_followup',
  qualification: 'FIXTURE_TESTED', executableActions: ['ops.task.create'], lifecycle: 'DRAFT', authorId: 'system', reviews: [], publishedBy: null, priority: 'P0',
};
