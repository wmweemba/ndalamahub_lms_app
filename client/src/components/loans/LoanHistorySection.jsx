import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight } from 'lucide-react';
import api from '@/utils/api';
import { Button } from '@/components/ui/button';
import { AuditEntryRow } from '@/components/settings/ActivityLog';

// Mounted only while the section is open, so nothing is fetched (and no query
// client is needed) until the user opens it.
function HistoryList({ loanId }) {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['audit-logs', 'loan', loanId],
    queryFn: async () => {
      const res = await api.get(`/audit-logs/loan/${loanId}`);
      return res.data.data.entries;
    },
  });

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading history...</p>;
  if (error) {
    return (
      <div>
        <p className="text-sm text-destructive mb-2">
          {error.response?.data?.message || 'Failed to load history'}
        </p>
        <Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
      </div>
    );
  }
  if (!data || data.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No activity yet. Changes are recorded from the day this feature went live.
      </p>
    );
  }
  return (
    <ul>
      {data.map((entry) => (
        <AuditEntryRow key={entry._id} entry={entry} />
      ))}
    </ul>
  );
}

/** Loan history. Closed by default and fetched only when opened. */
export default function LoanHistorySection({ loanId }) {
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;

  return (
    <div className="pt-4 border-t border-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between text-left"
      >
        <h3 className="text-sm font-medium text-foreground">History</h3>
        <Chevron className="w-4 h-4 text-muted-foreground" />
      </button>
      {open && loanId && (
        <div className="mt-3">
          <HistoryList loanId={loanId} />
        </div>
      )}
    </div>
  );
}
