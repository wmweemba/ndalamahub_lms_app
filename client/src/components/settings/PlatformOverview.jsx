import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Check, X } from 'lucide-react';
import api from '@/utils/api';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { KpiTile } from '@/components/ui/kpi-tile';
import { SubscriptionStatusPill } from '@/components/settings/SubscriptionStatusPill';
import { formatCurrency, formatDate } from '@/lib/format';

const ROLE_LABELS = {
  platform_admin: 'Platform Admin',
  lender_admin: 'Lender Admin',
  lender_officer: 'Lender Officer',
  employer_admin: 'Employer Admin',
  employer_hr: 'Employer HR',
  borrower: 'Borrower',
};

const humanise = (s) => {
  const t = String(s ?? '').replace(/[_.]/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

function formatUptime(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
}

function accessNote(accessUntil) {
  if (!accessUntil) return null;
  const days = Math.round((new Date(accessUntil).getTime() - Date.now()) / 86400000);
  if (days < 0) {
    const n = Math.abs(days);
    return `expired ${n} ${n === 1 ? 'day' : 'days'} ago`;
  }
  if (days === 0) return 'ends today';
  return `ends in ${days} ${days === 1 ? 'day' : 'days'}`;
}

function formatDateTime(date) {
  if (!date) return '—';
  return new Date(date).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function actorName(actor) {
  if (!actor) return 'System';
  return actor.name || actor.username || 'System';
}

function Row({ label, children }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="whitespace-nowrap text-right font-medium">{children}</span>
    </div>
  );
}

function Flag({ on, onText = 'Configured', offText = 'Not configured' }) {
  const Icon = on ? Check : X;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Icon
        className={`h-4 w-4 ${on ? 'text-status-success-fg' : 'text-status-danger-fg'}`}
        aria-hidden="true"
      />
      {on ? onText : offText}
    </span>
  );
}

function Section({ title, children }) {
  return (
    <Card className="p-4 sm:p-6">
      <h2 className="mb-3 text-base font-medium">{title}</h2>
      {children}
    </Card>
  );
}

export default function PlatformOverview() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['system-overview'],
    queryFn: async () => {
      const res = await api.get('/system/overview');
      return res.data.data;
    },
  });

  if (isLoading) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading platform overview">
        <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-[14px] bg-muted" />
          ))}
        </div>
        <div className="h-40 animate-pulse rounded-[14px] bg-muted" />
        <div className="h-40 animate-pulse rounded-[14px] bg-muted" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <Card className="p-6 text-center">
        <p className="mb-3 text-sm text-muted-foreground">Could not load the platform overview.</p>
        <Button variant="outline" onClick={() => refetch()}>
          Retry
        </Button>
      </Card>
    );
  }

  const { lenders, revenue, totals, health, recentBillingActivity } = data;
  const attention = lenders.attention || [];
  const attentionCount = attention.length;
  const overdueCount = attention.filter((l) =>
    ['past_due', 'read_only', 'suspended'].includes(l.status)
  ).length;
  const endingSoonCount = attentionCount - overdueCount;
  const payments = revenue.paymentsThisMonth || { count: 0, total: 0 };
  const integrations = health.integrations || {};
  const activity = (recentBillingActivity || []).slice(0, 10);

  return (
    <div className="space-y-4">
      <h1 className="text-[22px] font-medium">Platform overview</h1>

      <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-4">
        <KpiTile
          label="Lenders"
          value={lenders.total}
          sub={`${lenders.active} active · ${lenders.trialing} trialing`}
        />
        <KpiTile
          label="Needs attention"
          value={attentionCount}
          sub={`${overdueCount} overdue · ${endingSoonCount} ending soon`}
        />
        <KpiTile label="MRR" value={formatCurrency(revenue.mrr)} />
        <KpiTile
          label="Payments this month"
          value={formatCurrency(payments.total)}
          sub={`${payments.count} ${payments.count === 1 ? 'payment' : 'payments'}`}
        />
      </div>

      <Section title="Needs attention">
        {attention.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing needs attention.</p>
        ) : (
          <ul className="divide-y divide-border">
            {attention.map((l) => (
              <li key={l._id}>
                <Link
                  to="/settings?tab=billing"
                  className="flex flex-wrap items-center justify-between gap-2 py-3 hover:bg-muted/50"
                >
                  <span className="min-w-0 truncate text-sm font-medium">{l.name}</span>
                  <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <SubscriptionStatusPill status={l.status} />
                    {l.accessUntil && (
                      <span>
                        Access until {formatDate(l.accessUntil)} ({accessNote(l.accessUntil)})
                      </span>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Platform totals">
        <div className="grid gap-x-8 gap-y-4 @xl:grid-cols-2">
          <div className="divide-y divide-border">
            <p className="pb-1 text-xs text-muted-foreground">Users by role</p>
            {Object.entries(totals.usersByRole || {}).map(([role, n]) => (
              <Row key={role} label={ROLE_LABELS[role] || humanise(role)}>
                {n}
              </Row>
            ))}
            <Row label="Borrowers">{totals.borrowers}</Row>
          </div>
          <div className="divide-y divide-border">
            <p className="pb-1 text-xs text-muted-foreground">Loans by status</p>
            {Object.entries(totals.loansByStatus || {}).map(([st, n]) => (
              <Row key={st} label={humanise(st)}>
                {n}
              </Row>
            ))}
          </div>
        </div>
      </Section>

      <Section title="System health">
        <div className="grid gap-x-8 @xl:grid-cols-2">
          <div className="divide-y divide-border">
            <Row label="Uptime">{formatUptime(health.uptimeSeconds)}</Row>
            <Row label="App version">{health.appVersion}</Row>
            <Row label="Node version">{health.nodeVersion}</Row>
            <Row label="MongoDB version">{health.mongoVersion || 'Unknown'}</Row>
          </div>
          <div className="divide-y divide-border">
            <Row label="Email">
              <Flag on={integrations.email} />
            </Row>
            <Row label="Telegram">
              <Flag on={integrations.telegram} />
            </Row>
            <Row label="Lipila">
              <Flag on={integrations.lipilaConfigured} />
            </Row>
            <Row label="Lipila collection">
              <Flag on={integrations.lipilaEnabled} onText="On" offText="Off" />
            </Row>
            <Row label="Scheduled jobs">
              <Flag on={integrations.cron} onText="On" offText="Off" />
            </Row>
          </div>
        </div>
      </Section>

      <Section title="Recent billing activity">
        {activity.length === 0 ? (
          <p className="text-sm text-muted-foreground">No billing activity yet.</p>
        ) : (
          <>
            <table className="hidden w-full text-sm @2xl:table">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="pb-2 font-normal">When</th>
                  <th className="pb-2 font-normal">Company</th>
                  <th className="pb-2 font-normal">Action</th>
                  <th className="pb-2 font-normal">By</th>
                  <th className="pb-2 font-normal">Summary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {activity.map((a) => (
                  <tr key={a._id} className="align-top">
                    <td className="whitespace-nowrap py-2 pr-3">{formatDateTime(a.createdAt)}</td>
                    <td className="py-2 pr-3">{a.companyName || '—'}</td>
                    <td className="py-2 pr-3">{humanise(a.action)}</td>
                    <td className="py-2 pr-3">{actorName(a.actor)}</td>
                    <td className="py-2 text-muted-foreground">{a.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="divide-y divide-border @2xl:hidden">
              {activity.map((a) => (
                <li key={a._id} className="space-y-0.5 py-3 text-sm">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-medium">{a.companyName || '—'}</span>
                    <span className="text-xs text-muted-foreground">{formatDateTime(a.createdAt)}</span>
                  </div>
                  <div>
                    {humanise(a.action)} · {actorName(a.actor)}
                  </div>
                  <div className="break-words text-xs text-muted-foreground">{a.summary}</div>
                </li>
              ))}
            </ul>
          </>
        )}
      </Section>
    </div>
  );
}
