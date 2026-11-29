import type { RunStatus, StepStatus } from '@contract'
import { StateBadge } from '@/shared/ui/StateBadge'
import { RUN_LABEL, RUN_TONE, STEP_LABEL, STEP_TONE } from '../lib/status'

export function RunStatusBadge({ status }: { status: RunStatus }) {
  return <StateBadge tone={RUN_TONE[status]} label={RUN_LABEL[status]} pulse={status === 'running' || status === 'cancelling'} />
}

export function StepStatusBadge({ status }: { status: StepStatus }) {
  return <StateBadge tone={STEP_TONE[status]} label={STEP_LABEL[status]} pulse={status === 'submitted'} />
}
