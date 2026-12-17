import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { SubscriptionStatusPill } from '@/components/settings/SubscriptionStatusPill';
import api from '@/utils/api';
import { formatCurrency, formatDate } from '@/lib/format';

const INTERVAL_LABEL = { monthly: 'month', quarterly: 'quarter', biannual: '6 months', annual: 'year' };

const profileSchema = z.object({
  description: z.string().max(500, 'Keep the description under 500 characters'),
  phone: z.string().trim().min(1, 'Phone number is required'),
  email: z
    .string()
    .trim()
    .min(1, 'Email is required')
    .email('Enter a valid email address'),
  website: z.string(),
  street: z.string().trim().min(1, 'Street is required'),
  city: z.string().trim().min(1, 'City is required'),
  province: z.string().trim().min(1, 'Province is required'),
  postalCode: z.string(),
});

const profileDefaults = (c) => ({
  description: c?.description || '',
  phone: c?.contactInfo?.phone || '',
  email: c?.contactInfo?.email || '',
  website: c?.contactInfo?.website || '',
  street: c?.address?.street || '',
  city: c?.address?.city || '',
  province: c?.address?.province || '',
  postalCode: c?.address?.postalCode || '',
});

function Field({ label, id, error, children }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium text-foreground">{label}</label>
      {children}
      {error && <p className="text-xs text-status-danger-fg">{error}</p>}
    </div>
  );
}

function ReadRow({ label, value }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm text-foreground">{value || '—'}</dd>
    </div>
  );
}

const SET_BY_NDALAMAHUB = 'Set by NdalamaHub. Contact support to change this.';

function ProfileCard({ company, canEdit, onSaved }) {
  const [editing, setEditing] = useState(false);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm({ resolver: zodResolver(profileSchema), defaultValues: profileDefaults(company) });

  const cancel = () => {
    reset(profileDefaults(company));
    setEditing(false);
  };

  const onSubmit = async (v) => {
    try {
      const res = await api.put(`/companies/${company._id}`, {
        description: v.description,
        contactInfo: { phone: v.phone, email: v.email, website: v.website },
        address: { street: v.street, city: v.city, province: v.province, postalCode: v.postalCode },
      });
      const updated = res.data?.data || res.data;
      onSaved({ ...company, ...updated });
      reset(profileDefaults({ ...company, ...updated }));
      setEditing(false);
      toast.success('Company profile saved');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save company profile');
    }
  };

  return (
    <Card className="p-4 sm:p-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h3 className="text-base font-medium text-foreground">Profile</h3>
        {canEdit && !editing && (
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>Edit</Button>
        )}
      </div>

      {!editing ? (
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <ReadRow label="Name" value={company.name} />
          <ReadRow label="Description" value={company.description} />
          <ReadRow label="Phone" value={company.contactInfo?.phone} />
          <ReadRow label="Email" value={company.contactInfo?.email} />
          <ReadRow label="Website" value={company.contactInfo?.website} />
          <ReadRow
            label="Address"
            value={[company.address?.street, company.address?.city, company.address?.province, company.address?.postalCode]
              .filter(Boolean)
              .join(', ')}
          />
        </dl>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <Field label="Name" id="cp-name">
            <Input id="cp-name" value={company.name} readOnly disabled />
            <p className="text-xs text-muted-foreground">{SET_BY_NDALAMAHUB}</p>
          </Field>
          <Field label="Description" id="cp-description" error={errors.description?.message}>
            <Textarea id="cp-description" rows={3} {...register('description')} />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Phone" id="cp-phone" error={errors.phone?.message}><Input id="cp-phone" {...register('phone')} /></Field>
            <Field label="Email" id="cp-email" error={errors.email?.message}>
              <Input id="cp-email" type="email" {...register('email')} />
            </Field>
            <Field label="Website" id="cp-website"><Input id="cp-website" {...register('website')} /></Field>
            <Field label="Street" id="cp-street" error={errors.street?.message}><Input id="cp-street" {...register('street')} /></Field>
            <Field label="City" id="cp-city" error={errors.city?.message}><Input id="cp-city" {...register('city')} /></Field>
            <Field label="Province" id="cp-province" error={errors.province?.message}><Input id="cp-province" {...register('province')} /></Field>
            <Field label="Postal code" id="cp-postal"><Input id="cp-postal" {...register('postalCode')} /></Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={cancel} disabled={isSubmitting}>Cancel</Button>
            <Button type="submit" disabled={isSubmitting}>{isSubmitting ? 'Saving...' : 'Save'}</Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function LendingRulesCard({ company, canEdit, onSaved }) {
  const [max, setMax] = useState(String(company.settings?.maxLoanAmount ?? ''));
  const [multi, setMulti] = useState(!!company.settings?.allowMultipleLoans);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const save = async () => {
    const n = Number(max);
    if (!Number.isFinite(n) || n <= 0) {
      setError('Enter a maximum loan amount greater than 0');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const res = await api.put(`/companies/${company._id}/settings`, {
        settings: { maxLoanAmount: n, allowMultipleLoans: multi },
      });
      onSaved({ ...company, settings: { ...company.settings, ...(res.data?.data?.settings || {}) } });
      toast.success('Lending rules saved');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save lending rules');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="p-4 sm:p-6 lg:col-span-2">
      <h3 className="mb-1 text-base font-medium text-foreground">Lending rules</h3>
      <p className="mb-4 text-xs text-muted-foreground">
        These apply when borrowers apply through the borrower portal. Loan products set rates and terms.
      </p>
      <div className="max-w-sm space-y-4">
        <Field label="Maximum loan amount" id="lr-max" error={error}>
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">K</span>
            <Input
              id="lr-max"
              type="number"
              min="1"
              step="any"
              inputMode="decimal"
              value={max}
              disabled={!canEdit}
              onChange={(e) => setMax(e.target.value)}
            />
          </div>
        </Field>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            className="size-4 rounded border-input"
            checked={multi}
            disabled={!canEdit}
            onChange={(e) => setMulti(e.target.checked)}
          />
          Allow more than one active loan per borrower
        </label>
        {canEdit && (
          <Button onClick={save} disabled={saving}>{saving ? 'Saving...' : 'Save lending rules'}</Button>
        )}
      </div>
    </Card>
  );
}

function PlanCard() {
  const { data, isLoading } = useQuery({
    queryKey: ['subscription-status'],
    queryFn: () => api.get('/subscriptions/status').then((res) => res.data.data),
    staleTime: 60 * 1000,
  });
  const billing = data?.billing;
  const trialing = data?.effectiveStatus === 'trialing';
  const accessDate = trialing ? data?.trialEndsAt : data?.currentPeriodEnd;
  const accessLabel = trialing ? 'Trial ends' : 'Access until';
  const interval = billing?.interval ? INTERVAL_LABEL[billing.interval] || billing.interval : null;

  return (
    <Card className="p-4 sm:p-6">
      <h3 className="mb-4 text-base font-medium text-foreground">Your plan</h3>
      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading plan...</p>
      ) : !data || data.exempt ? (
        <p className="text-sm text-muted-foreground">No subscription is required for your account.</p>
      ) : (
        <div className="space-y-2 text-sm">
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">Status</span>
            <SubscriptionStatusPill status={data.effectiveStatus} />
          </div>
          {billing && interval && (
            <p className="text-foreground">{formatCurrency(billing.amount)} per {interval}</p>
          )}
          {accessDate && (
            <p className="text-muted-foreground">
              {accessLabel} <span className="font-mono text-foreground">{formatDate(accessDate)}</span>
            </p>
          )}
        </div>
      )}
      <div className="mt-4">
        <Button asChild variant="outline" size="sm">
          <Link to="/settings?tab=subscription">Manage subscription</Link>
        </Button>
      </div>
    </Card>
  );
}

export default function CompanySettings() {
  const [state, setState] = useState({ loading: true, user: null, company: null });

  useEffect(() => {
    let cancelled = false;
    api
      .get('/auth/me')
      .then((res) => {
        const user = res.data?.data?.user || null;
        const company = user?.company && typeof user.company === 'object' ? user.company : null;
        if (!cancelled) setState({ loading: false, user, company });
      })
      .catch(() => {
        if (!cancelled) setState({ loading: false, user: null, company: null });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const { loading, user, company } = state;
  const setCompany = (c) => setState((s) => ({ ...s, company: c }));

  if (loading) {
    return (
      <div className="flex justify-center p-6">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-border border-t-foreground" />
      </div>
    );
  }

  if (!company) {
    return (
      <div className="p-6 text-center">
        <h3 className="mb-1 text-base font-medium text-foreground">No company to show</h3>
        <p className="text-sm text-muted-foreground">Your account is not linked to a company yet.</p>
      </div>
    );
  }

  const isLenderAdmin = user.role === 'lender_admin';
  const isLenderOfficer = user.role === 'lender_officer';
  const lendingModel = company.lendingModel === 'direct' ? 'Direct lending' : 'Employer lending (payroll deduction)';

  return (
    <div className="space-y-4 sm:space-y-6">
      <ProfileCard company={company} canEdit={isLenderAdmin} onSaved={setCompany} />

      {(isLenderAdmin || isLenderOfficer) && (
        <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-2">
          <Card className="p-4 sm:p-6">
            <h3 className="mb-2 text-base font-medium text-foreground">Lending model</h3>
            <p className="text-sm text-foreground">{lendingModel}</p>
            <p className="mt-1 text-xs text-muted-foreground">{SET_BY_NDALAMAHUB}</p>
          </Card>

          <Card className="p-4 sm:p-6">
            <h3 className="mb-2 text-base font-medium text-foreground">Website applications</h3>
            <p className="text-sm text-foreground">{company.publicIntake?.enabled ? 'On' : 'Off'}</p>
            {company.publicIntake?.enabled && company.publicIntake?.slug && (
              <p className="text-sm text-muted-foreground">
                Slug <span className="font-mono text-foreground">{company.publicIntake.slug}</span>
              </p>
            )}
            <p className="mt-1 text-xs text-muted-foreground">{SET_BY_NDALAMAHUB}</p>
          </Card>

          {isLenderAdmin && <PlanCard />}

          <LendingRulesCard company={company} canEdit={isLenderAdmin} onSaved={setCompany} />
        </div>
      )}
    </div>
  );
}
