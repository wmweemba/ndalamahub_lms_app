import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { StatusPill } from '@/components/ui/status-pill';
import { Edit, Power, Trash2 } from 'lucide-react';

function formatDate(value) {
  return new Date(value).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function Field({ label, children }) {
  return (
    <div className="flex flex-col gap-0.5 py-3 border-b border-border last:border-0 sm:flex-row sm:gap-4">
      <dt className="text-xs font-medium text-muted-foreground sm:w-32 sm:shrink-0 sm:pt-0.5">{label}</dt>
      <dd className="text-sm text-foreground break-words min-w-0">{children || '—'}</dd>
    </div>
  );
}

// Side panel built from the Radix dialog: right-hand panel on md+, full screen on phones.
export default function UserDetailSheet({ user, roleLabel, canEdit, canDelete, onEdit, onDelete, onToggleStatus, onClose }) {
  if (!user) return null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        className="top-0 right-0 left-auto h-full max-h-none w-full max-w-none translate-x-0 translate-y-0 content-start rounded-none border-0 border-l sm:max-w-none md:max-w-md lg:max-w-md xl:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{user.firstName} {user.lastName}</DialogTitle>
          <DialogDescription>@{user.username}</DialogDescription>
        </DialogHeader>
        <dl>
          <Field label="Full name">{user.firstName} {user.lastName}</Field>
          <Field label="Username">@{user.username}</Field>
          <Field label="Email">{user.email}</Field>
          <Field label="Phone">{user.phone}</Field>
          <Field label="Role">{roleLabel}</Field>
          <Field label="Company">{user.company?.name}</Field>
          <Field label="Department">{user.department}</Field>
          <Field label="Status"><StatusPill status={user.isActive ? 'active' : 'inactive'} /></Field>
          <Field label="Last login">{user.lastLogin ? formatDate(user.lastLogin) : 'Never'}</Field>
          {user.createdAt && <Field label="Created">{formatDate(user.createdAt)}</Field>}
        </dl>
        {(canEdit || canDelete) && (
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end sm:gap-3">
            {canEdit && (
              <Button variant="outline" onClick={() => onEdit(user)}>
                <Edit className="w-4 h-4 mr-2" />
                Edit
              </Button>
            )}
            {canEdit && onToggleStatus && (
              <Button variant="outline" onClick={() => onToggleStatus(user)}>
                <Power className="w-4 h-4 mr-2" />
                {user.isActive ? 'Deactivate' : 'Activate'}
              </Button>
            )}
            {canDelete && (
              <Button
                variant="outline"
                onClick={() => onDelete(user._id)}
                className="text-status-danger-fg border-status-danger-fg/30 hover:bg-status-danger-bg"
              >
                <Trash2 className="w-4 h-4 mr-2" />
                Delete
              </Button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
