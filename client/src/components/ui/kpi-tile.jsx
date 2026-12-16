import { cn } from '@/lib/utils';

// One KPI tile style for every dashboard and report grid (UI_SPEC §3 metric cards):
// same surface-tint card for all tiles, no border/shadow. `tone` only colours the value.
const TONE_CLASSES = {
  default: 'text-foreground',
  info: 'text-status-info-fg',
  accent: 'text-tint-accent-fg',
};

export function KpiTile({ label, value, sub, tone = 'default', className }) {
  return (
    <div className={cn('min-w-0 rounded-[14px] bg-muted p-3 sm:p-4', className)}>
      <p className="mb-1 truncate text-xs text-muted-foreground sm:mb-2">{label}</p>
      <p
        className={cn(
          'truncate font-mono text-lg font-medium tabular-nums sm:text-[22px]',
          TONE_CLASSES[tone]
        )}
        title={typeof value === 'string' ? value : undefined}
      >
        {value}
      </p>
      {sub && <p className="mt-1 text-xs text-muted-foreground break-words">{sub}</p>}
    </div>
  );
}

export default KpiTile;
