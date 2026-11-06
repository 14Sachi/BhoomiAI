/**
 * BhoomiAI Government Edition - Administration Console
 * User management (admin-only creation, lockout toggling, TOTP reset),
 * and System Rules Editor with cryptographic versioning and audit logging.
 */

import React, { useState, useEffect } from 'react';
import {
  Users,
  Sliders,
  UserPlus,
  Lock,
  Unlock,
  Shield,
  Save,
  CheckCircle2,
  AlertCircle,
  FileCheck,
} from 'lucide-react';
import { SystemRulesConfig, User, UserRole } from '../types/index.ts';
import { Language, translations } from '../i18n/translations.ts';
import { LegalDisclaimer } from '../components/LegalDisclaimer.tsx';

interface AdminViewProps {
  currentUser: User | null;
  language: Language;
}

export const AdminView: React.FC<AdminViewProps> = ({ currentUser, language }) => {
  const t = translations[language];

  const [activeTab, setActiveTab] = useState<'USERS' | 'RULES'>('USERS');
  const [users, setUsers] = useState<User[]>([]);
  const [rules, setRules] = useState<SystemRulesConfig | null>(null);
  const [isSavingRules, setIsSavingRules] = useState<boolean>(false);
  const [showAddUserModal, setShowAddUserModal] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // New user form state
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('reviewer');
  const [newUserDesignation, setNewUserDesignation] = useState('');
  const [newUserDept, setNewUserDept] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('GovBhoomi@2026');
  const [newUserMfa, setNewUserMfa] = useState(true);

  const fetchUsers = async () => {
    try {
      const res = await fetch('/api/v1/admin/users');
      if (res.ok) {
        const data = await res.json();
        setUsers(data);
      }
    } catch (err) {
      console.error('Failed to load users:', err);
    }
  };

  const fetchRules = async () => {
    try {
      const res = await fetch('/api/v1/admin/rules');
      if (res.ok) {
        const data = await res.json();
        setRules(data);
      }
    } catch (err) {
      console.error('Failed to load rules:', err);
    }
  };

  useEffect(() => {
    fetchUsers();
    fetchRules();
  }, []);

  const handleToggleLock = async (userId: string, lock: boolean) => {
    try {
      const res = await fetch(`/api/v1/admin/users/${userId}/lock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lock }),
      });
      if (res.ok) {
        fetchUsers();
        setFeedback({
          type: 'success',
          message: `User account ${lock ? 'locked' : 'unlocked'} successfully.`,
        });
      }
    } catch {
      setFeedback({ type: 'error', message: 'Failed to toggle account lock.' });
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch('/api/v1/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newUserName,
          email: newUserEmail,
          role: newUserRole,
          designation: newUserDesignation,
          department: newUserDept,
          tempPassword: newUserPassword,
          mfaEnabled: newUserMfa,
        }),
      });

      if (res.ok) {
        setShowAddUserModal(false);
        fetchUsers();
        setFeedback({ type: 'success', message: 'New officer account provisioned.' });
        setNewUserName('');
        setNewUserEmail('');
      } else {
        const err = await res.json();
        setFeedback({ type: 'error', message: err.error || 'Failed to create user' });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message });
    }
  };

  const handleSaveRules = async () => {
    if (!rules) return;
    setIsSavingRules(true);
    try {
      const res = await fetch('/api/v1/admin/rules', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rules),
      });
      if (res.ok) {
        const updated = await res.json();
        setRules(updated);
        setFeedback({
          type: 'success',
          message: `System rules updated to Version #${updated.version} and logged to audit chain.`,
        });
      }
    } catch {
      setFeedback({ type: 'error', message: 'Failed to update rules.' });
    } finally {
      setIsSavingRules(false);
    }
  };

  return (
    <div className="space-y-6">
      <LegalDisclaimer language={language} />

      {/* Admin Header with Tabs */}
      <div className="bg-white rounded-lg border border-slate-300 p-5 shadow-xs">
        <div className="flex items-center justify-between flex-wrap gap-4">
          <div>
            <div className="flex items-center gap-2 text-teal-800 font-bold text-xs uppercase">
              <Shield className="w-4 h-4 text-amber-500" />
              <span>State Administrative Governance</span>
            </div>
            <h2 className="text-lg font-black text-slate-900 mt-1">
              System Administration &amp; Governance Console
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Admin-only staff provisioning, security lockout controls, and versioned rules configuration.
            </p>
          </div>

          <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-md text-xs font-semibold">
            <button
              onClick={() => setActiveTab('USERS')}
              className={`px-3 py-1.5 rounded transition-colors flex items-center gap-1.5 ${
                activeTab === 'USERS' ? 'bg-teal-800 text-white shadow-xs' : 'text-slate-700'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>User Accounts ({users.length})</span>
            </button>
            <button
              onClick={() => setActiveTab('RULES')}
              className={`px-3 py-1.5 rounded transition-colors flex items-center gap-1.5 ${
                activeTab === 'RULES' ? 'bg-teal-800 text-white shadow-xs' : 'text-slate-700'
              }`}
            >
              <Sliders className="w-3.5 h-3.5" />
              <span>Rules Configuration (v{rules?.version || 1})</span>
            </button>
          </div>
        </div>

        {feedback && (
          <div
            className={`mt-4 p-3 rounded text-xs font-semibold flex items-center gap-2 ${
              feedback.type === 'success'
                ? 'bg-emerald-50 text-emerald-900 border border-emerald-300'
                : 'bg-red-50 text-red-900 border border-red-300'
            }`}
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>{feedback.message}</span>
          </div>
        )}
      </div>

      {/* Tab 1: User Accounts Management */}
      {activeTab === 'USERS' && (
        <div className="bg-white rounded-lg border border-slate-300 shadow-xs overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">
              Provisioned Revenue Officers &amp; Staff (No Self-Signup Allowed)
            </h3>
            <button
              onClick={() => setShowAddUserModal(true)}
              className="px-3 py-1.5 bg-[#0f766e] hover:bg-[#115e59] text-white text-xs font-bold rounded shadow-xs inline-flex items-center gap-1.5"
            >
              <UserPlus className="w-3.5 h-3.5 text-amber-300" />
              <span>Provision New Officer</span>
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 text-slate-700 border-b border-slate-200 font-semibold">
                <tr>
                  <th className="py-2.5 px-4">Officer Name</th>
                  <th className="py-2.5 px-4">Government Email</th>
                  <th className="py-2.5 px-4">Assigned Role</th>
                  <th className="py-2.5 px-4">Designation &amp; Department</th>
                  <th className="py-2.5 px-4">MFA Status</th>
                  <th className="py-2.5 px-4">Account Status</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 font-bold text-slate-900">{u.name}</td>
                    <td className="py-3 px-4 font-mono text-slate-700">{u.email}</td>
                    <td className="py-3 px-4 font-semibold text-teal-900">
                      <span className="px-2 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200 text-[10px] uppercase">
                        {u.role}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-slate-600">
                      <div>{u.designation}</div>
                      <div className="text-[10px] text-slate-400">{u.department}</div>
                    </td>
                    <td className="py-3 px-4">
                      {u.mfaEnabled ? (
                        <span className="text-emerald-700 font-bold text-[10px]">TOTP Enforced</span>
                      ) : (
                        <span className="text-slate-400 text-[10px]">Standard</span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {u.isLocked ? (
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-red-100 text-red-800">
                          Locked ({u.failedLoginAttempts} failed)
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">
                          Active
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      {u.isLocked ? (
                        <button
                          onClick={() => handleToggleLock(u.id, false)}
                          className="px-2.5 py-1 text-xs font-semibold rounded bg-emerald-50 text-emerald-800 border border-emerald-300 hover:bg-emerald-100 inline-flex items-center gap-1"
                        >
                          <Unlock className="w-3 h-3" />
                          <span>Unlock</span>
                        </button>
                      ) : (
                        <button
                          onClick={() => handleToggleLock(u.id, true)}
                          className="px-2.5 py-1 text-xs font-semibold rounded bg-slate-100 text-slate-700 border border-slate-300 hover:bg-slate-200 inline-flex items-center gap-1"
                        >
                          <Lock className="w-3 h-3" />
                          <span>Lock</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: System Rules Configuration with Versioning */}
      {activeTab === 'RULES' && rules && (
        <div className="bg-white rounded-lg border border-slate-300 shadow-xs p-6 space-y-6">
          <div className="flex items-center justify-between border-b pb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Governance &amp; Extraction Rules Engine (Version #{rules.version})
              </h3>
              <p className="text-xs text-slate-500">
                Last updated at {new Date(rules.updatedAt).toLocaleString()} by {rules.updatedBy}
              </p>
            </div>
            <button
              onClick={handleSaveRules}
              disabled={isSavingRules}
              className="px-4 py-2 bg-[#0f766e] hover:bg-[#115e59] text-white text-xs font-bold rounded shadow-xs inline-flex items-center gap-2"
            >
              <Save className="w-3.5 h-3.5 text-amber-300" />
              <span>{isSavingRules ? 'Saving Version...' : 'Save & Increment Version'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Maker-Checker Enforcement Rule */}
            <div className="p-4 rounded-md border border-slate-200 bg-slate-50/50 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-900">
                  Maker-Checker Segregation of Duties
                </label>
                <input
                  type="checkbox"
                  checked={rules.makerCheckerEnforced}
                  onChange={(e) =>
                    setRules({ ...rules, makerCheckerEnforced: e.target.checked })
                  }
                  className="w-4 h-4 text-teal-600 rounded"
                />
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                When enabled, a reviewer cannot verify any record whose latest draft edits were made by them. Another authorized reviewer must verify.
              </p>
            </div>

            {/* Auto-Process Rule (Hard Gate) */}
            <div className="p-4 rounded-md border border-amber-300 bg-amber-50/50 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-amber-950">
                  Autonomous Auto-Process Flag (Shadow Mode)
                </label>
                <input
                  type="checkbox"
                  checked={rules.autoProcessEnabled}
                  onChange={(e) =>
                    setRules({ ...rules, autoProcessEnabled: e.target.checked })
                  }
                  className="w-4 h-4 text-teal-600 rounded"
                />
              </div>
              <p className="text-xs text-amber-900 leading-relaxed">
                <strong>Government Hard Rule:</strong> Must remain FALSE for supervised pilots. Every record requires human verification. Shadow mode records what auto-processing would have done.
              </p>
            </div>

            {/* Minimum Confidence Threshold */}
            <div className="p-4 rounded-md border border-slate-200 bg-slate-50/50 space-y-2">
              <label className="text-xs font-bold text-slate-900 block">
                Minimum Word Confidence Alert Threshold: {rules.minConfidenceThreshold}%
              </label>
              <input
                type="range"
                min="50"
                max="95"
                value={rules.minConfidenceThreshold}
                onChange={(e) =>
                  setRules({ ...rules, minConfidenceThreshold: parseInt(e.target.value) })
                }
                className="w-full accent-teal-700 cursor-pointer"
              />
              <p className="text-xs text-slate-500">
                Fields extracted with word confidence below this score are automatically flagged with warning tags for reviewer attention.
              </p>
            </div>

            {/* Document Retention Days */}
            <div className="p-4 rounded-md border border-slate-200 bg-slate-50/50 space-y-2">
              <label className="text-xs font-bold text-slate-900 block">
                Statutory Document Retention: {rules.documentRetentionDays} days (7 Years)
              </label>
              <input
                type="number"
                value={rules.documentRetentionDays}
                onChange={(e) =>
                  setRules({ ...rules, documentRetentionDays: parseInt(e.target.value) || 2555 })
                }
                className="w-full text-xs font-mono px-3 py-1.5 rounded border border-slate-300"
              />
              <p className="text-xs text-slate-500">
                Encrypted original documents are retained for legal audit compliance under the State Land Records Preservation Code.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Add Officer Modal */}
      {showAddUserModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-md p-6 text-slate-900 border border-slate-300">
            <h3 className="text-base font-bold text-slate-900 border-b pb-2 mb-4">
              Provision Official Government User
            </h3>
            <form onSubmit={handleCreateUser} className="space-y-3 text-xs">
              <div>
                <label className="font-semibold block mb-1">Full Name &amp; Title</label>
                <input
                  type="text"
                  required
                  value={newUserName}
                  onChange={(e) => setNewUserName(e.target.value)}
                  placeholder="e.g. Ramesh Chandra Verma"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
              </div>
              <div>
                <label className="font-semibold block mb-1">Government Email ID</label>
                <input
                  type="email"
                  required
                  value={newUserEmail}
                  onChange={(e) => setNewUserEmail(e.target.value)}
                  placeholder="e.g. ramesh.verma@bhoomi.gov.in"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold block mb-1">Assigned Role</label>
                  <select
                    value={newUserRole}
                    onChange={(e) => setNewUserRole(e.target.value as UserRole)}
                    className="w-full px-2 py-1.5 rounded border border-slate-300 bg-white"
                  >
                    <option value="operator">Operator</option>
                    <option value="reviewer">Reviewer</option>
                    <option value="supervisor">Supervisor</option>
                    <option value="auditor">Auditor</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div>
                  <label className="font-semibold block mb-1">Temporary Password</label>
                  <input
                    type="text"
                    value={newUserPassword}
                    onChange={(e) => setNewUserPassword(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                  />
                </div>
              </div>
              <div>
                <label className="font-semibold block mb-1">Designation &amp; Branch</label>
                <input
                  type="text"
                  value={newUserDesignation}
                  onChange={(e) => setNewUserDesignation(e.target.value)}
                  placeholder="e.g. Kanoongo / Revenue Inspector"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
              </div>
              <div>
                <label className="font-semibold block mb-1">Department / District Office</label>
                <input
                  type="text"
                  value={newUserDept}
                  onChange={(e) => setNewUserDept(e.target.value)}
                  placeholder="e.g. Tehsil Office, Revenue Branch"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300"
                />
              </div>

              <div className="pt-4 flex items-center justify-end gap-2 border-t">
                <button
                  type="button"
                  onClick={() => setShowAddUserModal(false)}
                  className="px-3 py-1.5 text-slate-700 hover:bg-slate-100 rounded"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-[#0f766e] hover:bg-[#115e59] text-white font-bold rounded"
                >
                  Save &amp; Provision
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
