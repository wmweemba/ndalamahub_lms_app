import { useState } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@/components/ui/select';
import api from '@/utils/api';

const INTERVAL_OPTIONS = [
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'biannual', label: 'Bi-annual' },
  { value: 'annual', label: 'Annual' },
];

const schema = z.object({
  amount: z
    .string()
    .trim()
    .refine((v) => v !== '' && Number.isFinite(Number(v)) && Number(v) > 0, 'Enter an amount greater than 0')
    .refine((v) => /^\d+(\.\d{1,2})?$/.test(v), 'Use at most 2 decimal places')
    .refine((v) => Number(v) <= 1000000, 'Amount must be at most 1,000,000'),
  interval: z.enum(['monthly', 'quarterly', 'biannual', 'annual']),
  selfServeEnabled: z.boolean(),
});

export default function BillingConfigDialog({ company, onClose }) {
  const queryClient = useQueryClient();
  const billing = company.subscription?.billing;
  const [error, setError] = useState(null);

  const {
    register,
    control,
    handleSubmit,
    watch,
    setValue,
    formState: { errors, isValid },
  } = useForm({
    resolver: zodResolver(schema),
    mode: 'onChange',
    defaultValues: {
      amount: billing?.amount != null ? String(billing.amount) : '',
      interval: billing?.interval || undefined,
      selfServeEnabled: Boolean(billing?.selfServeEnabled),
    },
  });

  const selfServeEnabled = watch('selfServeEnabled');

  const mutation = useMutation({
    mutationFn: async (values) => {
      const response = await api.put(`/subscriptions/${company._id}/billing-config`, {
        amount: Number(values.amount),
        interval: values.interval,
        selfServeEnabled: values.selfServeEnabled,
      });
      return response.data;
    },
    onSuccess: () => {
      toast.success('Billing setup saved');
      queryClient.invalidateQueries({ queryKey: ['subscriptions'] });
      queryClient.invalidateQueries({ queryKey: ['subscription-audit', company._id] });
      onClose();
    },
    onError: (err) => {
      const message = err.response?.data?.message || 'Failed to save billing setup';
      setError(message);
      toast.error(message);
    },
  });

  const onSubmit = (values) => {
    setError(null);
    mutation.mutate(values);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Billing setup — {company.name}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          {error && <div className="p-3 bg-status-danger-bg text-status-danger-fg rounded-2xl text-sm">{error}</div>}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="billing-amount">Amount (ZMW)</Label>
              <Input
                id="billing-amount"
                type="text"
                inputMode="decimal"
                className="font-mono text-right"
                {...register('amount')}
              />
              {errors.amount && (
                <p className="text-xs text-status-danger-fg mt-1">{errors.amount.message}</p>
              )}
            </div>
            <div>
              <Label htmlFor="billing-interval">Interval</Label>
              <Controller
                control={control}
                name="interval"
                render={({ field }) => (
                  <Select value={field.value || ''} onValueChange={field.onChange}>
                    <SelectTrigger id="billing-interval">
                      <SelectValue placeholder="Select interval" />
                    </SelectTrigger>
                    <SelectContent>
                      {INTERVAL_OPTIONS.map((o) => (
                        <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="billing-online" className="mb-0">Let this lender pay online</Label>
            <button
              id="billing-online"
              type="button"
              role="switch"
              aria-checked={selfServeEnabled}
              disabled={!isValid}
              onClick={() => setValue('selfServeEnabled', !selfServeEnabled, { shouldValidate: true })}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 ${
                selfServeEnabled ? 'bg-primary' : 'bg-input'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 rounded-full bg-background shadow transition-transform ${
                  selfServeEnabled ? 'translate-x-5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!isValid || mutation.isPending}>
              {mutation.isPending ? 'Saving...' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
