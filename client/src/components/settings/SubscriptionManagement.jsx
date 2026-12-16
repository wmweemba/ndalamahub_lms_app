import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { getCurrentUser } from '@/utils/roleUtils';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import api from '@/utils/api';
import { formatDate, formatCurrency } from '@/lib/format';
import { getAccessUntil, daysUntil } from '@/lib/subscription';
import RecordSubscriptionPaymentDialog from './RecordSubscriptionPaymentDialog';
import SubscriptionHistoryDialog from './SubscriptionHistoryDialog';
import BillingConfigDialog from './BillingConfigDialog';
import { CreditCard, Edit, Wallet, History, Settings2, ChevronDown } from 'lucide-react';

const FEE_SUFFIX = {
  monthly: 'month',
  quarterly: 'quarter',
  biannual: '6 months',
  annual: 'year',
};

function formatFee(billing) {
  if (!billing || !billing.amount || !FEE_SUFFIX[billing.interval]) return null;
  return `${formatCurrency(billing.amount)} / ${FEE_SUFFIX[billing.interval]}`;
}

const STATUS_OPTIONS = ['trialing', 'active', 'past_due', 'read_only', 'suspended', 'cancelled'];

// Subscription status -> pill tint mapping, UI_SPEC §17 Step 2. Same tints as
// StatusPill, but StatusPill's tint map has no subscription statuses and it
// cannot take a human label, so the pill is built here with the same classes.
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

const ATTENTION = ['past_due', 'read_only', 'suspended'];
const SORT_RANK = { past_due: 0, read_only: 0, suspended: 0, trialing: 1, active: 2 };
const MONTHS_PER_INTERVAL = { monthly: 1, quarterly: 3, biannual: 6, annual: 12 };

const NOTE_TONE_CLASS = {
  danger: 'text-status-danger-fg',
  warning: 'text-status-warning-fg',
  neutral: 'text-muted-foreground',
};

function statusOf(lender) {
  return lender.subscription?.status || 'trialing';
}

function SubscriptionStatusPill({ status }) {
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

// Monthly-equivalent of a lender's configured fee, or 0 when not configured.
function monthlyEquivalent(billing) {
  const months = MONTHS_PER_INTERVAL[billing?.interval];
  if (!months || !(billing?.amount > 0)) return 0;
  return billing.amount / months;
}

function formatMrr(value) {
  return `K${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function accessNote(subscription) {
  const { date, kind } = getAccessUntil(subscription);
  if (!date) return null;
  const caption = kind === 'trial' ? 'Trial' : 'Paid';
  const status = subscription?.status;
  if (status === 'suspended' || status === 'cancelled') return { text: caption, tone: 'neutral' };
  const days = daysUntil(date);
  if (days < 0) {
    const ago = Math.abs(days);
    return { text: `Expired ${ago} ${ago === 1 ? 'day' : 'days'} ago`, tone: 'danger' };
  }
  if (days === 0) return { text: 'Ends today', tone: 'warning' };
  if (days <= 14) return { text: `Ends in ${days} ${days === 1 ? 'day' : 'days'}`, tone: 'warning' };
  return { text: caption, tone: 'neutral' };
}

function AccessUntilCell({ subscription }) {
  const { date } = getAccessUntil(subscription);
  const note = accessNote(subscription);
  if (!date) return <span className="text-muted-foreground">—</span>;
  return (
    <div>
      <div className="font-mono text-foreground whitespace-nowrap">{formatDate(date)}</div>
      {note && <div className={cn('text-xs whitespace-nowrap', NOTE_TONE_CLASS[note.tone])}>{note.text}</div>}
    </div>
  );
}

function FeeCell({ billing }) {
  const fee = formatFee(billing);
  if (!fee) return <span className="text-muted-foreground">Not set</span>;
  return (
    <div>
      <div className="font-mono text-foreground whitespace-nowrap">{fee}</div>
      {billing.selfServeEnabled && <div className="text-xs text-muted-foreground">Online</div>}
    </div>
  );
}

function ManageMenu({ lender, onAdjust, onSetup, onRecord, onHistory }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" aria-label={`Manage ${lender.name}`}>
          Manage <ChevronDown className="w-3.5 h-3.5 ml-1" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => onAdjust(lender)}>
          <Edit className="w-3.5 h-3.5 mr-2" /> Adjust
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onSetup(lender)}>
          <Settings2 className="w-3.5 h-3.5 mr-2" /> Billing setup
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onRecord(lender)}>
          <Wallet className="w-3.5 h-3.5 mr-2" /> Record payment
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onHistory(lender)}>
          <History className="w-3.5 h-3.5 mr-2" /> View history
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const ROW_GRID = 'md:grid md:grid-cols-[minmax(0,2fr)_7rem_minmax(0,1.3fr)_minmax(0,1.3fr)_6rem] md:items-center md:gap-4';

function SummaryTile({ label, value }) {
  return (
    <div className="rounded-2xl border border-border p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-medium text-foreground font-mono">{value}</div>
    </div>
  );
}

function companyIdOf(user) {
  const c = user?.company;
  return c && typeof c === 'object' ? c._id : c || null;
}

export default function SubscriptionManagement() {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(null);
  const [recording, setRecording] = useState(null);
  const [viewingHistory, setViewingHistory] = useState(null);
  const [configuring, setConfiguring] = useState(null);

  const { data: lenders = [], isLoading: loading, isError } = useQuery({
    queryKey: ['subscriptions'],
    queryFn: async () => {
      const response = await api.get('/subscriptions');
      return response.data.success ? response.data.data.lenders : [];
    },
  });
  const error = isError ? 'Failed to load subscriptions' : null;

  const ownerId = companyIdOf(getCurrentUser());
  const { rows, summary } = useMemo(() => {
    const isOwner = (l) => Boolean(ownerId) && l._id === ownerId;
    const others = lenders.filter((l) => !isOwner(l));
    const owner = lenders.filter(isOwner);
    const sorted = [...others].sort(
      (a, b) =>
        (SORT_RANK[statusOf(a)] ?? 3) - (SORT_RANK[statusOf(b)] ?? 3) || a.name.localeCompare(b.name)
    );
    return {
      rows: [...sorted, ...owner].map((l) => ({ lender: l, isOwner: isOwner(l) })),
      summary: {
        active: others.filter((l) => statusOf(l) === 'active').length,
        trialing: others.filter((l) => statusOf(l) === 'trialing').length,
        attention: others.filter((l) => ATTENTION.includes(statusOf(l))).length,
        mrr: others.reduce((sum, l) => sum + monthlyEquivalent(l.subscription?.billing), 0),
      },
    };
  }, [lenders, ownerId]);

  const handleUpdated = (updatedCompany) => {
    queryClient.invalidateQueries({ queryKey: ['subscriptions'] });
    queryClient.invalidateQueries({ queryKey: ['subscription-audit', updatedCompany._id] });
    setEditing(null);
  };

  if (loading) {
    return (
      <div className="p-8 flex justify-center">
        <div className="h-6 w-6 rounded-full border-2 border-border border-t-foreground animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Card className="p-4 sm:p-6 rounded-2xl">
        <h3 className="text-base font-medium text-foreground mb-4 flex items-center">
          <CreditCard className="w-4 h-4 mr-2 text-muted-foreground" />
          Lender subscriptions
        </h3>

        {error && (
          <div className="mb-4 p-4 bg-status-danger-bg text-status-danger-fg rounded-2xl text-sm">{error}</div>
        )}

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
          <SummaryTile label="Active" value={summary.active} />
          <SummaryTile label="Trialing" value={summary.trialing} />
          <SummaryTile label="Needs attention" value={summary.attention} />
          <SummaryTile label="MRR" value={formatMrr(summary.mrr)} />
        </div>

        <div role="table" className="text-sm">
          <div
            role="row"
            className={cn(ROW_GRID, 'hidden py-2 text-xs font-medium text-muted-foreground border-b border-border')}
          >
            <div role="columnheader">Lender</div>
            <div role="columnheader">Status</div>
            <div role="columnheader">Fee</div>
            <div role="columnheader">Access until</div>
            <div role="columnheader" className="text-right">
              <span className="sr-only">Actions</span>
            </div>
          </div>
          <div className="space-y-3 md:space-y-0">
            {rows.map(({ lender, isOwner }) => (
              <div
                key={lender._id}
                role="row"
                className={cn(
                  ROW_GRID,
                  'rounded-2xl border border-border p-4 space-y-3 md:space-y-0 md:rounded-none md:border-0 md:border-b md:px-0 md:py-3 md:last:border-b-0'
                )}
              >
                <div role="cell" className="flex items-start justify-between gap-2 md:block">
                  <div className="min-w-0">
                    <div className="font-medium text-foreground truncate">{lender.name}</div>
                    {isOwner && <div className="text-xs text-muted-foreground">Platform owner</div>}
                  </div>
                  <div className="md:hidden">
                    <SubscriptionStatusPill status={statusOf(lender)} />
                  </div>
                </div>
                <div role="cell" className="hidden md:block">
                  <SubscriptionStatusPill status={statusOf(lender)} />
                </div>
                <div role="cell" className="flex items-start justify-between gap-2 md:block">
                  <span className="text-xs text-muted-foreground md:hidden">Fee</span>
                  <FeeCell billing={lender.subscription?.billing} />
                </div>
                <div role="cell" className="flex items-start justify-between gap-2 md:block">
                  <span className="text-xs text-muted-foreground md:hidden">Access until</span>
                  <AccessUntilCell subscription={lender.subscription} />
                </div>
                <div role="cell" className="flex justify-end">
                  <ManageMenu
                    lender={lender}
                    onAdjust={setEditing}
                    onSetup={setConfiguring}
                    onRecord={setRecording}
                    onHistory={setViewingHistory}
                  />
                </div>
              </div>
            ))}
          </div>
          {lenders.length === 0 && (
            <p className="text-center text-muted-foreground py-6 text-sm">No lender companies found.</p>
          )}
        </div>
      </Card>

      {editing && (
        <EditSubscriptionDialog
          company={editing}
          onClose={() => setEditing(null)}
          onUpdated={handleUpdated}
        />
      )}

      {configuring && (
        <BillingConfigDialog company={configuring} onClose={() => setConfiguring(null)} />
      )}

      {recording && (
        <RecordSubscriptionPaymentDialog company={recording} onClose={() => setRecording(null)} />
      )}

      {viewingHistory && (
        <SubscriptionHistoryDialog company={viewingHistory} onClose={() => setViewingHistory(null)} />
      )}
    </div>
  );
}

function EditSubscriptionDialog({ company, onClose, onUpdated }) {
  const toInputDate = (date) => (date ? new Date(date).toISOString().slice(0, 10) : '');

  const [formData, setFormData] = useState({
    status: company.subscription?.status || 'trialing',
    plan: company.subscription?.plan || 'standard',
    trialEndsAt: toInputDate(company.subscription?.trialEndsAt),
    currentPeriodEnd: toInputDate(company.subscription?.currentPeriodEnd),
    notes: company.subscription?.notes || '',
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      setLoading(true);
      setError(null);
      const response = await api.put(`/subscriptions/${company._id}`, {
        status: formData.status,
        plan: formData.plan,
        trialEndsAt: formData.trialEndsAt || null,
        currentPeriodEnd: formData.currentPeriodEnd || null,
        notes: formData.notes,
      });
      if (response.data.success) {
        toast.success('Subscription updated');
        onUpdated(response.data.data.company);
      }
    } catch (err) {
      const message = err.response?.data?.message || 'Failed to update subscription';
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit subscription — {company.name}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && <div className="p-3 bg-status-danger-bg text-status-danger-fg rounded-2xl text-sm">{error}</div>}

          <div>
            <Label>Status</Label>
            <Select value={formData.status} onValueChange={(value) => setFormData((p) => ({ ...p, status: value }))}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUS_OPTIONS.map((s) => (
                  <SelectItem key={s} value={s}>{s.replace('_', ' ')}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label>Plan</Label>
            <Input value={formData.plan} onChange={(e) => setFormData((p) => ({ ...p, plan: e.target.value }))} />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Trial ends</Label>
              <Input
                type="date"
                value={formData.trialEndsAt}
                onChange={(e) => setFormData((p) => ({ ...p, trialEndsAt: e.target.value }))}
              />
            </div>
            <div>
              <Label>Current period ends</Label>
              <Input
                type="date"
                value={formData.currentPeriodEnd}
                onChange={(e) => setFormData((p) => ({ ...p, currentPeriodEnd: e.target.value }))}
              />
              {formData.status === 'active' && !formData.currentPeriodEnd && (
                <p className="text-xs text-status-danger-fg mt-1">Required to set status to active</p>
              )}
            </div>
          </div>

          <div>
            <Label>Notes (manual billing bookkeeping)</Label>
            <Textarea
              value={formData.notes}
              onChange={(e) => setFormData((p) => ({ ...p, notes: e.target.value }))}
              rows={3}
            />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={loading}>{loading ? 'Saving...' : 'Save'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
