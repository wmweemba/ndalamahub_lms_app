import { cn } from '@/lib/utils';

// Same tints and labels as the local pill in SubscriptionManagement.jsx.
const STATUS_TINT = {
  trialing: 'bg-status-info-bg text-status-info-fg',
  active: 'bg-status-success-bg text-status-success-fg',
  past_due: 'bg-status-warning-bg text-status-warning-fg',
  read_only: 'bg-status-warning-bg text-status-warning-fg',
  suspended: 'bg-status-danger-bg text-status-danger-fg',
  cancelled: 'bg-status-danger-bg text-status-danger-fg',
};

const STATUS_LABEL = {
  trialing: 'Trialing',
  active: 'Active',
  past_due: 'Past due',
  read_only: 'Read only',
  suspended: 'Suspended',
  cancelled: 'Cancelled',
};

export function SubscriptionStatusPill({ status }) {
  return (
    <span
      className={cn(
        'inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium',
        STATUS_TINT[status] || 'bg-[#F0F0EE] text-[#5F5E5A]'
      )}
    >
      {STATUS_LABEL[status] || String(status).replace(/_/g, ' ')}
    </span>
  );
}

export default SubscriptionStatusPill;
