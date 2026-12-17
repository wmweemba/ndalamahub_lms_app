import { useState, useEffect } from 'react';
import { toast } from 'sonner';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import api from '@/utils/api';
import CreateUserDialog from './CreateUserDialog';
import EditUserDialog from './EditUserDialog';
import { StatusPill } from '@/components/ui/status-pill';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import UserDetailSheet from './UserDetailSheet';
import { Plus, Edit, Trash2, Search, Users, MoreHorizontal, Eye, Power } from 'lucide-react';

// Canonical role -> pill tint mapping for this surface, UI_SPEC §17 Step 2. Reuse this map
// wherever a role badge is needed on Settings/User Management surfaces.
const ROLE_TINT_CLASSES = {
  platform_admin: 'bg-status-info-bg text-status-info-fg',
  lender_admin: 'bg-[#7E78D2]/15 text-[#3C3489]',
  lender_officer: 'bg-[#7E78D2]/15 text-[#3C3489]',
  employer_admin: 'bg-status-success-bg/70 text-status-success-fg',
  employer_hr: 'bg-status-success-bg/70 text-status-success-fg',
  borrower: 'bg-[#F0F0EE] text-[#5F5E5A]',
};

const initials = (user) => `${user.firstName?.charAt(0) || ''}${user.lastName?.charAt(0) || ''}`;

function RolePill({ role, label }) {
  return (
    <span className={`inline-flex whitespace-nowrap px-2.5 py-0.5 text-xs font-medium rounded-full ${ROLE_TINT_CLASSES[role] || ROLE_TINT_CLASSES.borrower}`}>
      {label}
    </span>
  );
}

const SELECT_CLASSES =
  'h-10 rounded-md border border-input bg-background px-3 py-2 text-sm';

export default function UserManagement() {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [currentUser, setCurrentUser] = useState(null);
  const [companyFilter, setCompanyFilter] = useState('all');
  const [viewingId, setViewingId] = useState(null);

  useEffect(() => {
    fetchUsers();
    fetchCurrentUser();
  }, []);

  const fetchCurrentUser = async () => {
    try {
      const response = await api.get('/auth/me');
      if (response.data.success) {
        setCurrentUser(response.data.data.user);
      }
    } catch (err) {
      console.error('Failed to fetch current user:', err);
    }
  };

  const fetchUsers = async () => {
    try {
      setLoading(true);
      const response = await api.get('/users');
      if (response.data.success) {
        setUsers(response.data.data);
      }
    } catch (err) {
      setError('Failed to load users');
      console.error('Users fetch error:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteUser = async (userId) => {
    if (!confirm('Delete this user? Users with loan history are deactivated instead.')) {
      return;
    }

    try {
      const response = await api.delete(`/users/${userId}`);
      if (response.data.success) {
        if (response.data.data?.deactivated) {
          setUsers(users.map(user =>
            user._id === userId ? { ...user, isActive: false } : user
          ));
          toast.success('User has loan history, so they were deactivated instead of deleted.');
        } else {
          setUsers(users.filter(user => user._id !== userId));
          setViewingId(null);
          toast.success('User deleted');
        }
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete user');
      console.error('Delete user error:', err);
    }
  };

  const handleToggleUserStatus = async (userId, currentStatus) => {
    try {
      const response = await api.patch(`/users/${userId}/status`, {
        isActive: !currentStatus
      });
      if (response.data.success) {
        setUsers(users.map(user =>
          user._id === userId
            ? { ...user, isActive: !currentStatus }
            : user
        ));
        toast.success(`User ${!currentStatus ? 'activated' : 'deactivated'}`);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update user status');
      console.error('Toggle user status error:', err);
    }
  };

  const getRoleDisplayName = (role) => {
    const roleNames = {
      'platform_admin': 'Platform Admin',
      'lender_admin': 'Lender Admin',
      'lender_officer': 'Lender Officer',
      'employer_admin': 'Employer Admin',
      'employer_hr': 'Employer HR',
      'borrower': 'Borrower'
    };
    return roleNames[role] || role;
  };

  const canEditUser = (user) => {
    if (!currentUser) return false;

    const roleHierarchy = {
      'platform_admin': 6,
      'lender_admin': 5,
      'lender_officer': 4,
      'employer_admin': 3,
      'employer_hr': 2,
      'borrower': 1
    };

    // Can't edit yourself
    if (user._id === currentUser._id) return false;

    // Can only edit users with lower role hierarchy
    return roleHierarchy[currentUser.role] > roleHierarchy[user.role];
  };

  const canDeleteUser = (user) => {
    return canEditUser(user) && user._id !== currentUser._id;
  };

  const filteredUsers = users.filter(user => {
    const matchesSearch =
      user.firstName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      user.lastName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      user.email.toLowerCase().includes(searchTerm.toLowerCase()) ||
      user.username.toLowerCase().includes(searchTerm.toLowerCase());

    const matchesRole = roleFilter === 'all' || user.role === roleFilter;
    const matchesStatus = statusFilter === 'all' ||
      (statusFilter === 'active' && user.isActive) ||
      (statusFilter === 'inactive' && !user.isActive);

    const matchesCompany = companyFilter === 'all' || user.company?._id === companyFilter;

    return matchesSearch && matchesRole && matchesStatus && matchesCompany;
  });

  const isPlatformAdmin = currentUser?.role === 'platform_admin';
  const companyOptions = Array.from(
    new Map(users.filter((u) => u.company?._id).map((u) => [u.company._id, u.company])).values()
  ).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  const viewingUser = users.find((u) => u._id === viewingId) || null;

  const renderMenu = (user) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Actions for ${user.firstName} ${user.lastName}`}
          className="inline-flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <MoreHorizontal className="w-5 h-5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => setViewingId(user._id)}>
          <Eye className="w-4 h-4" /> View details
        </DropdownMenuItem>
        {canEditUser(user) && (
          <DropdownMenuItem onSelect={() => setEditingUser(user)}>
            <Edit className="w-4 h-4" /> Edit
          </DropdownMenuItem>
        )}
        {canEditUser(user) && (
          <DropdownMenuItem onSelect={() => handleToggleUserStatus(user._id, user.isActive)}>
            <Power className="w-4 h-4" /> {user.isActive ? 'Deactivate' : 'Activate'}
          </DropdownMenuItem>
        )}
        {canDeleteUser(user) && (
          <DropdownMenuItem
            onSelect={() => handleDeleteUser(user._id)}
            className="text-status-danger-fg focus:text-status-danger-fg"
          >
            <Trash2 className="w-4 h-4" /> Delete
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  if (loading) {
    return (
      <div className="p-6 flex justify-center">
        <div className="h-6 w-6 rounded-full border-2 border-border border-t-foreground animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Card className="p-6 rounded-2xl">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center space-x-3">
            <Users className="w-5 h-5 text-muted-foreground" />
            <h3 className="text-base font-medium text-foreground">User Management</h3>
          </div>
          <Button
            onClick={() => setShowCreateDialog(true)}
            className="flex items-center"
          >
            <Plus className="w-4 h-4 mr-2" />
            Add user
          </Button>
        </div>

        {error && (
          <div className="mb-4 p-4 bg-status-danger-bg text-status-danger-fg rounded-2xl text-sm">
            {error}
          </div>
        )}

        {/* Filters */}
        <div className="grid grid-cols-1 gap-3 mb-6 sm:grid-cols-3">
          <div className="relative sm:col-span-3">
            <Search className="w-4 h-4 absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search users..."
              aria-label="Search users"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 h-10 rounded-md border border-input bg-background text-sm"
            />
          </div>

          <select
            aria-label="Filter by role"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            className={SELECT_CLASSES}
          >
            <option value="all">All roles</option>
            <option value="platform_admin">Platform Admin</option>
            <option value="lender_admin">Lender Admin</option>
            <option value="lender_officer">Lender Officer</option>
            <option value="employer_admin">Employer Admin</option>
            <option value="employer_hr">Employer HR</option>
            <option value="borrower">Borrower</option>
          </select>

          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className={SELECT_CLASSES}
          >
            <option value="all">All status</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>

          {isPlatformAdmin && (
            <select
              aria-label="Filter by company"
              value={companyFilter}
              onChange={(e) => setCompanyFilter(e.target.value)}
              className={SELECT_CLASSES}
            >
              <option value="all">All companies</option>
              {companyOptions.map((c) => (
                <option key={c._id} value={c._id}>{c.name}</option>
              ))}
            </select>
          )}
        </div>

        {/* Users table (wide container) */}
        <div className="hidden @2xl:block">
          <table className="w-full table-fixed">
            <thead>
              <tr className="border-b border-border">
                <th className="px-3 py-3 text-left text-xs font-medium text-muted-foreground w-[34%]">User</th>
                <th className="px-3 py-3 text-left text-xs font-medium text-muted-foreground w-[20%]">Role</th>
                <th className="px-3 py-3 text-left text-xs font-medium text-muted-foreground">Company</th>
                <th className="px-3 py-3 text-left text-xs font-medium text-muted-foreground w-[14%]">Status</th>
                <th className="px-3 py-3 w-14"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {filteredUsers.map((user) => (
                <tr
                  key={user._id}
                  tabIndex={0}
                  onClick={() => setViewingId(user._id)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setViewingId(user._id);
                    }
                  }}
                  className="border-b border-border last:border-0 cursor-pointer hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <td className="px-3 py-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 shrink-0 bg-status-info-bg rounded-full flex items-center justify-center">
                        <span className="text-status-info-fg font-medium text-sm">{initials(user)}</span>
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-foreground truncate">{user.firstName} {user.lastName}</div>
                        <div className="text-sm text-muted-foreground truncate">@{user.username}</div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-3"><RolePill role={user.role} label={getRoleDisplayName(user.role)} /></td>
                  <td className="px-3 py-3 min-w-0">
                    <div className="text-sm text-foreground truncate">{user.company?.name || 'No company'}</div>
                    {user.department && <div className="text-xs text-muted-foreground truncate">{user.department}</div>}
                  </td>
                  <td className="px-3 py-3 whitespace-nowrap">
                    <StatusPill status={user.isActive ? 'active' : 'inactive'} className="whitespace-nowrap" />
                  </td>
                  <td className="px-3 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                    {renderMenu(user)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* User cards (narrow container) */}
        <div className="@2xl:hidden space-y-3">
          {filteredUsers.map((user) => (
            <div
              key={user._id}
              role="button"
              tabIndex={0}
              onClick={() => setViewingId(user._id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setViewingId(user._id);
                }
              }}
              className="rounded-2xl border border-border p-4 cursor-pointer active:bg-muted/50"
            >
              <div className="text-sm font-medium text-foreground">{user.firstName} {user.lastName}</div>
              <div className="text-sm text-muted-foreground">@{user.username}</div>
              <div className="flex flex-wrap items-center gap-2 mt-2">
                <RolePill role={user.role} label={getRoleDisplayName(user.role)} />
                <StatusPill status={user.isActive ? 'active' : 'inactive'} />
              </div>
              <div className="text-sm text-muted-foreground mt-2">{user.company?.name || 'No company'}</div>
            </div>
          ))}
        </div>

        {filteredUsers.length === 0 && (
          <div className="text-center py-12">
            <Users className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
            <h3 className="text-base font-medium text-foreground mb-2">No users found</h3>
            <p className="text-sm text-muted-foreground">
              {searchTerm || roleFilter !== 'all' || statusFilter !== 'all' || companyFilter !== 'all'
                ? 'Try adjusting your search criteria.'
                : 'Get started by creating your first user.'
              }
            </p>
          </div>
        )}
      </Card>

      <UserDetailSheet
        user={viewingUser}
        roleLabel={viewingUser ? getRoleDisplayName(viewingUser.role) : ''}
        canEdit={!!viewingUser && canEditUser(viewingUser)}
        canDelete={!!viewingUser && canDeleteUser(viewingUser)}
        onEdit={(u) => { setViewingId(null); setEditingUser(u); }}
        onDelete={handleDeleteUser}
        onToggleStatus={(usr) => handleToggleUserStatus(usr._id, usr.isActive)}
        onClose={() => setViewingId(null)}
      />

      {/* Create User Dialog */}
      {showCreateDialog && (
        <CreateUserDialog
          onClose={() => setShowCreateDialog(false)}
          onUserCreated={(newUser) => {
            setUsers([...users, newUser]);
            setShowCreateDialog(false);
          }}
        />
      )}

      {/* Edit User Dialog */}
      {editingUser && (
        <EditUserDialog
          user={editingUser}
          onClose={() => setEditingUser(null)}
          onUserUpdated={(updatedUser) => {
            setUsers(users.map(user =>
              user._id === updatedUser._id ? updatedUser : user
            ));
            setEditingUser(null);
          }}
        />
      )}
    </div>
  );
}
