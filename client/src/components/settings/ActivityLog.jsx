import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronDown, ChevronRight } from 'lucide-react';
import api from '@/utils/api';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PaginationControls } from '@/components/ui/pagination-controls';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ACTIVITY_TYPE_OPTIONS, describeEntry, formatActivityTime } from '@/lib/auditLabels';

const PAGE_SIZE = 25;
const EMPTY_TEXT = 'No activity yet. Changes are recorded from the day this feature went live.';

const show = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v));

function Snapshot({ title, data, fields }) {
  if (!data || typeof data !== 'object') return null;
  const keys = fields && fields.length ? fields.filter((k) => k in data) : Object.keys(data);
  if (keys.length === 0) return null;
  return (
    <div className="min-w-0">
      <p className="text-xs font-medium text-muted-foreground mb-1">{title}</p>
      <dl className="space-y-1">
        {keys.map((k) => (
          <div key={k} className="flex gap-2 text-xs">
            <dt className="text-muted-foreground shrink-0">{k}</dt>
            <dd className="font-mono text-foreground break-all">{show(data[k])}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** One activity row: a sentence, the date and time under it, and an expandable before/after. */
export function AuditEntryRow({ entry }) {
  const [open, setOpen] = useState(false);
  const noteAdded = Boolean(entry.meta?.noteAdded || entry.reason);
  const hasDetail = entry.before || entry.after || noteAdded || entry.changedFields?.length > 0;
  const Chevron = open ? ChevronDown : ChevronRight;

  return (
    <li className="py-3 border-b border-border last:border-0">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-foreground">{describeEntry(entry)}</p>
          <p className="text-xs text-muted-foreground mt-1">{formatActivityTime(entry.createdAt)}</p>
        </div>
        {hasDetail && (
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={open}
            aria-label={open ? 'Hide details' : 'Show details'}
            onClick={() => setOpen((o) => !o)}
          >
            <Chevron className="w-4 h-4" />
          </Button>
        )}
      </div>
      {open && hasDetail && (
        <div className="mt-3 rounded-[10px] bg-muted/50 p-3 space-y-3">
          {noteAdded && (
            <p className="text-xs text-foreground">A note was added</p>
          )}
          {entry.changedFields?.length > 0 && (
            <p className="text-xs text-foreground">
              <span className="text-muted-foreground">Changed: </span>
              {entry.changedFields.join(', ')}
            </p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Snapshot title="Before" data={entry.before} fields={entry.changedFields} />
            <Snapshot title="After" data={entry.after} fields={entry.changedFields} />
          </div>
        </div>
      )}
    </li>
  );
}

export default function ActivityLog() {
  const [page, setPage] = useState(1);
  const [entityType, setEntityType] = useState('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [exporting, setExporting] = useState(false);

  const filters = () => {
    const p = {};
    if (entityType !== 'all') p.entityType = entityType;
    if (from) p.from = from;
    if (to) p.to = to;
    return p;
  };

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['audit-logs', { page, entityType, from, to }],
    queryFn: async () => {
      const res = await api.get('/audit-logs', { params: { ...filters(), page, limit: PAGE_SIZE } });
      return res.data.data;
    },
  });

  const resetPage = (setter) => (value) => {
    setter(value);
    setPage(1);
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const res = await api.get('/audit-logs/export', { params: filters(), responseType: 'blob' });
      const blob = new Blob([res.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `activity-${new Date().toISOString().split('T')[0]}.xlsx`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      let message = 'Failed to export activity';
      try {
        // With responseType blob, an error body arrives as a Blob.
        const body = err.response?.data;
        const parsed = body instanceof Blob ? JSON.parse(await body.text()) : body;
        if (parsed?.message) message = parsed.message;
      } catch {
        /* keep the default message */
      }
      toast.error(message);
    } finally {
      setExporting(false);
    }
  };

  const entries = data?.entries || [];

  return (
    <Card className="p-4 md:p-6 rounded-2xl">
      <div className="flex flex-wrap items-end gap-3 mb-4">
        <div className="w-full sm:w-48">
          <Label htmlFor="activity-type" className="text-xs text-muted-foreground">Type</Label>
          <Select value={entityType} onValueChange={resetPage(setEntityType)}>
            <SelectTrigger id="activity-type" aria-label="Type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All activity</SelectItem>
              {ACTIVITY_TYPE_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex-1 min-w-36">
          <Label htmlFor="activity-from" className="text-xs text-muted-foreground">From</Label>
          <Input id="activity-from" type="date" value={from} max={to || undefined} onChange={(e) => resetPage(setFrom)(e.target.value)} />
        </div>
        <div className="flex-1 min-w-36">
          <Label htmlFor="activity-to" className="text-xs text-muted-foreground">To</Label>
          <Input id="activity-to" type="date" value={to} min={from || undefined} onChange={(e) => resetPage(setTo)(e.target.value)} />
        </div>
        <Button variant="outline" className="w-full sm:w-auto sm:ml-auto" onClick={handleExport} disabled={exporting}>
          {exporting ? 'Exporting...' : 'Export to Excel'}
        </Button>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground py-6 text-center">Loading activity...</p>
      ) : error ? (
        <div className="py-6 text-center">
          <p className="text-sm text-destructive mb-3">
            {error.response?.data?.message || 'Failed to load activity'}
          </p>
          <Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
        </div>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground py-6 text-center">{EMPTY_TEXT}</p>
      ) : (
        <>
          <ul>
            {entries.map((entry) => (
              <AuditEntryRow key={entry._id} entry={entry} />
            ))}
          </ul>
          <PaginationControls
            page={data.page}
            totalPages={data.totalPages}
            total={data.total}
            pageSize={PAGE_SIZE}
            onPageChange={setPage}
          />
        </>
      )}
    </Card>
  );
}
