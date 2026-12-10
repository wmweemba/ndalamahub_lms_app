import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import api from '@/utils/api';
import { formatCurrency, formatDate } from '@/lib/format';
import LipilaPayCard from './LipilaPayCard';
import { useLipilaConfig } from './useLipilaConfig';

const INTERVAL_LABEL = {
  monthly: 'month',
  quarterly: 'quarter',
  biannual: '6 months',
  annual: 'year',
};

export default function LenderSubscriptionPanel() {
  const { data: config, isLoading, isError } = useLipilaConfig();
  const { data: history = [] } = useQuery({
    queryKey: ['lipila-history'],
    queryFn: () => api.get('/billing/lipila/history').then((res) => res.data.data),
    retry: false,
  });

  if (isLoading) {
    return <p className="p-4 text-sm text-muted-foreground">Loading subscription...</p>;
  }

  const available = !isError && config?.enabled === true;
  const interval = config?.interval ? INTERVAL_LABEL[config.interval] || config.interval : null;

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-border bg-card p-5 space-y-2">
        <h2 className="text-base font-medium text-foreground">Subscription</h2>
        {config?.accessUntil && (
          <p className="text-sm text-foreground">
            Access until <span className="font-mono">{formatDate(config.accessUntil)}</span>
          </p>
        )}
        {config?.amount != null && interval && (
          <p className="text-sm text-muted-foreground">
            {formatCurrency(config.amount)} per {interval}
          </p>
        )}
        {available && config.nextAccessUntil && (
          <p className="text-sm text-muted-foreground">
            Paying now extends access to <span className="font-mono">{formatDate(config.nextAccessUntil)}</span>
          </p>
        )}
      </section>

      {available ? (
        <LipilaPayCard config={config} />
      ) : (
        <p className="text-sm text-muted-foreground">
          To renew, <Link to="/support" className="underline text-foreground">contact Nexus</Link>.
        </p>
      )}

      <section className="space-y-2">
        <h3 className="text-sm font-medium text-foreground">Payment history</h3>
        {history.length === 0 ? (
          <p className="text-sm text-muted-foreground">No payments recorded yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
            {history.map((p, i) => (
              <li key={`${p.date}-${i}`} className="flex items-center justify-between gap-3 p-3 text-sm">
                <span className="text-foreground">{formatDate(p.date)}</span>
                <span className="font-mono text-foreground">{formatCurrency(p.amount)}</span>
                <span className="text-muted-foreground">Paid until {formatDate(p.periodEnd)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
