import React, { useCallback, useEffect, useState } from 'react';
import { BookOpen, Cpu, Download, ExternalLink, RefreshCw, Save, UserPlus } from 'lucide-react';
import { ConfirmDialog, formatDateTime, formatRoleLabel } from '../components/StatusText.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useI18n } from '../context/I18nContext.tsx';
import { bhoomiApi } from '../services/api.ts';
import {
  DEFAULT_VALIDATION_SETTINGS,
  type AuthUser,
  type HybridMlStatus,
  type OcrRoutingMode,
  type PendingAccessRequest,
  type SystemValidationSettings,
  type UserRole,
} from '../types/bhoomi.ts';

const OCR_MODE_LABELS: Record<OcrRoutingMode, string> = {
  hybrid_tiered: 'Hybrid Tiered (Local OCR fast-path -> Vision on unclear/low-confidence)',
  local_only: 'Local Offline Only (Tesseract WASM + Local ML, zero external API calls)',
  vision_first: 'Vision-First (Direct Multimodal Vision OCR with local fallback)',
};

export function SettingsPage() {
  const { user } = useAuth();
  const { t } = useI18n();
  const isAdmin = user?.role === 'administrator';

  const [settings, setSettings] = useState<SystemValidationSettings>(DEFAULT_VALIDATION_SETTINGS);
  const [mlStatus, setMlStatus] = useState<HybridMlStatus | null>(null);
  const [usersList, setUsersList] = useState<AuthUser[]>([]);
  const [pendingRequests, setPendingRequests] = useState<PendingAccessRequest[]>([]);
  const [pendingRoleChoices, setPendingRoleChoices] = useState<
    Record<number, 'officer' | 'reviewer'>
  >({});
  const [busyRequestId, setBusyRequestId] = useState<number | null>(null);
  const [rejectTarget, setRejectTarget] = useState<PendingAccessRequest | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [retrainingMl, setRetrainingMl] = useState(false);
  const [exportingDataset, setExportingDataset] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null,
  );

  // Admin create user form
  const [newFullName, setNewFullName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('officer');
  const [newDept, setNewDept] = useState('District Revenue Office');
  const [creatingUser, setCreatingUser] = useState(false);

  // Account password change form (local accounts)
  const [currentPassword, setCurrentPassword] = useState('');
  const [nextPassword, setNextPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [settingsRes, mlRes] = await Promise.all([
        bhoomiApi.getSettings(),
        bhoomiApi.getMlStatus(),
      ]);
      setSettings(settingsRes.settings);
      setMlStatus(mlRes);
      if (isAdmin) {
        const [usersRes, pendingRes] = await Promise.all([
          bhoomiApi.getUsers(),
          bhoomiApi.getPendingRequests(),
        ]);
        setUsersList(usersRes.users);
        setPendingRequests(pendingRes.requests);
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to load settings.',
      });
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setSavingSettings(true);
    setFeedback(null);
    try {
      const res = await bhoomiApi.updateSettings(settings);
      setSettings(res.settings);
      const mlRes = await bhoomiApi.getMlStatus();
      setMlStatus(mlRes);
      setFeedback({
        type: 'success',
        message: 'Validation, confidence thresholds, and hybrid OCR routing updated in PostgreSQL.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleRetrainLocalMl = async () => {
    if (!isAdmin) return;
    setRetrainingMl(true);
    setFeedback(null);
    try {
      const res = await bhoomiApi.retrainLocalMl();
      const mlRes = await bhoomiApi.getMlStatus();
      setMlStatus(mlRes);
      setFeedback({
        type: 'success',
        message: `Local bilingual document classifier retrained (${res.localClassifier.version}, ${res.localClassifier.totalSamples} samples, ${res.localClassifier.vocabularySize} features).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to retrain local ML classifier.',
      });
    } finally {
      setRetrainingMl(false);
    }
  };

  const handleExportDataset = async () => {
    if (!isAdmin) return;
    setExportingDataset(true);
    setFeedback(null);
    try {
      const res = await bhoomiApi.exportMlDatasetJsonl('all');
      setFeedback({
        type: 'success',
        message: `Exported ${res.recordCount} labeled land records to ${res.filename} for custom Vision/OCR model fine-tuning.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to export fine-tuning dataset.',
      });
    } finally {
      setExportingDataset(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setCreatingUser(true);
    setFeedback(null);
    try {
      await bhoomiApi.createUser({
        fullName: newFullName,
        email: newEmail,
        password: newPassword,
        role: newRole,
        department: newDept,
      });
      setNewFullName('');
      setNewEmail('');
      setNewPassword('');
      const usersRes = await bhoomiApi.getUsers();
      setUsersList(usersRes.users);
      setFeedback({ type: 'success', message: 'Authorized user account provisioned.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to provision user.',
      });
    } finally {
      setCreatingUser(false);
    }
  };

  const handleToggleUser = async (
    target: AuthUser,
    changes: { role?: UserRole; isActive?: boolean },
  ) => {
    setFeedback(null);
    try {
      await bhoomiApi.updateUser(target.id, changes);
      const usersRes = await bhoomiApi.getUsers();
      setUsersList(usersRes.users);
      const approvedPending =
        changes.isActive === true && !target.isActive && target.authProvider === 'google';
      setFeedback({
        type: 'success',
        message: approvedPending
          ? `Approved access for ${target.fullName}.`
          : `Updated access policy for ${target.fullName}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update user.',
      });
    }
  };

  const handleApproveRequest = async (req: PendingAccessRequest) => {
    const role = pendingRoleChoices[req.id] ?? 'officer';
    setBusyRequestId(req.id);
    setFeedback(null);
    try {
      await bhoomiApi.approvePendingRequest(req.id, role);
      const [usersRes, pendingRes] = await Promise.all([
        bhoomiApi.getUsers(),
        bhoomiApi.getPendingRequests(),
      ]);
      setUsersList(usersRes.users);
      setPendingRequests(pendingRes.requests);
      setFeedback({
        type: 'success',
        message: `Approved ${req.fullName} as ${formatRoleLabel(role)}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to approve access request.',
      });
    } finally {
      setBusyRequestId(null);
    }
  };

  const handleConfirmRejectRequest = async () => {
    if (!rejectTarget) return;
    const target = rejectTarget;
    setBusyRequestId(target.id);
    setFeedback(null);
    try {
      await bhoomiApi.rejectPendingRequest(target.id);
      const pendingRes = await bhoomiApi.getPendingRequests();
      setPendingRequests(pendingRes.requests);
      setRejectTarget(null);
      setFeedback({
        type: 'success',
        message: `Rejected and deleted access request from ${target.fullName}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to reject access request.',
      });
    } finally {
      setBusyRequestId(null);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setChangingPassword(true);
    setFeedback(null);
    try {
      await bhoomiApi.changePassword({
        currentPassword,
        newPassword: nextPassword,
      });
      setCurrentPassword('');
      setNextPassword('');
      setFeedback({
        type: 'success',
        message: 'Password updated and prior active sessions revoked.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to change password.',
      });
    } finally {
      setChangingPassword(false);
    }
  };

  if (loading) {
    return (
      <div role="status" className="p-8 text-sm text-[#4B5B6B]">
        {t('settings.loading')}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-[#0F1D2B]">{t('settings.title')}</h2>
        <p className="text-sm text-[#4B5B6B] mt-0.5">{t('settings.subtitle')}</p>
      </div>

      {!isAdmin && user && (
        <div
          role="status"
          className="p-3.5 rounded-md border border-[#DCE3E0] bg-[#FAFBFB] text-xs text-[#334155]"
        >
          {t('settings.readOnlyBanner', { role: t(`role.${user.role}`) })}
        </div>
      )}

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-md border text-sm ${
            feedback.type === 'success'
              ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
              : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
          }`}
        >
          {feedback.message}
        </div>
      )}

      {/* Configurable Validation & Hybrid OCR Routing Settings */}
      <form
        onSubmit={handleSaveSettings}
        className="bg-white border border-[#DCE3E0] rounded-lg p-6 space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-4 border-b border-[#E5EAE8]">
          <div>
            <h3 className="text-sm font-semibold text-[#0F1D2B]">
              {t('settings.validationHeading')}
            </h3>
            <p className="text-xs text-[#4B5B6B] mt-0.5">
              {isAdmin
                ? 'Changes apply immediately to subsequent document uploads and re-validations.'
                : 'Read-only view. Administrator privileges are required to modify validation rules.'}
            </p>
          </div>
          {isAdmin && (
            <button
              type="submit"
              disabled={savingSettings}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors disabled:opacity-50 whitespace-nowrap self-start sm:self-auto"
            >
              <Save className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {savingSettings ? t('settings.savingRules') : t('settings.saveRulesBtn')}
              </span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          <div className="md:col-span-2">
            <label
              htmlFor="setting-ocr-mode"
              className="block text-xs font-medium text-[#334155] mb-1"
            >
              {t('settings.ocrModeLabel')}
            </label>
            <select
              id="setting-ocr-mode"
              disabled={!isAdmin}
              value={settings.ocrMode}
              onChange={(e) =>
                setSettings((s) => ({
                  ...s,
                  ocrMode: e.target.value as OcrRoutingMode,
                }))
              }
              className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B] disabled:bg-[#F8FAF9]"
            >
              <option value="hybrid_tiered">{OCR_MODE_LABELS.hybrid_tiered}</option>
              <option value="local_only">{OCR_MODE_LABELS.local_only}</option>
              <option value="vision_first">{OCR_MODE_LABELS.vision_first}</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="setting-escalation-threshold"
              className="block text-xs font-medium text-[#334155] mb-1"
            >
              {t('settings.escalationThresholdLabel')}
            </label>
            <input
              id="setting-escalation-threshold"
              type="number"
              min={40}
              max={95}
              disabled={!isAdmin || settings.ocrMode !== 'hybrid_tiered'}
              value={settings.localEscalationConfidenceThreshold}
              onChange={(e) =>
                setSettings((s) => ({
                  ...s,
                  localEscalationConfidenceThreshold: Number(e.target.value),
                }))
              }
              className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B] disabled:bg-[#F8FAF9]"
            />
          </div>

          <div>
            <label
              htmlFor="setting-high-conf"
              className="block text-xs font-medium text-[#334155] mb-1"
            >
              {t('settings.highThresholdLabel')}
            </label>
            <input
              id="setting-high-conf"
              type="number"
              min={50}
              max={99}
              disabled={!isAdmin}
              value={settings.highConfidenceThreshold}
              onChange={(e) =>
                setSettings((s) => ({ ...s, highConfidenceThreshold: Number(e.target.value) }))
              }
              className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B] disabled:bg-[#F8FAF9]"
            />
          </div>

          <div>
            <label
              htmlFor="setting-med-conf"
              className="block text-xs font-medium text-[#334155] mb-1"
            >
              {t('settings.mediumThresholdLabel')}
            </label>
            <input
              id="setting-med-conf"
              type="number"
              min={20}
              max={95}
              disabled={!isAdmin}
              value={settings.mediumConfidenceThreshold}
              onChange={(e) =>
                setSettings((s) => ({ ...s, mediumConfidenceThreshold: Number(e.target.value) }))
              }
              className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B] disabled:bg-[#F8FAF9]"
            />
          </div>

          <div>
            <label
              htmlFor="setting-max-area"
              className="block text-xs font-medium text-[#334155] mb-1"
            >
              {t('settings.maxAreaLabel')}
            </label>
            <input
              id="setting-max-area"
              type="number"
              min={1}
              max={100000}
              disabled={!isAdmin}
              value={settings.maxAreaHectares}
              onChange={(e) =>
                setSettings((s) => ({ ...s, maxAreaHectares: Number(e.target.value) }))
              }
              className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B] disabled:bg-[#F8FAF9]"
            />
          </div>

          <div>
            <label
              htmlFor="setting-ocr-lang"
              className="block text-xs font-medium text-[#334155] mb-1"
            >
              {t('settings.defaultLangLabel')}
            </label>
            <select
              id="setting-ocr-lang"
              disabled={!isAdmin}
              value={settings.defaultOcrLanguage}
              onChange={(e) =>
                setSettings((s) => ({
                  ...s,
                  defaultOcrLanguage: e.target.value as 'eng' | 'hin' | 'eng+hin',
                }))
              }
              className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B] disabled:bg-[#F8FAF9]"
            >
              <option value="eng+hin">{t('upload.langBilingual')}</option>
              <option value="eng">{t('upload.langEnglish')}</option>
              <option value="hin">{t('upload.langHindi')}</option>
            </select>
          </div>

          <div className="md:col-span-2">
            <label
              htmlFor="setting-survey-regex"
              className="block text-xs font-medium text-[#334155] mb-1"
            >
              {t('settings.surveyPatternLabel')}
            </label>
            <input
              id="setting-survey-regex"
              type="text"
              disabled={!isAdmin}
              value={settings.surveyNumberPattern}
              onChange={(e) =>
                setSettings((s) => ({ ...s, surveyNumberPattern: e.target.value }))
              }
              className="w-full px-3 py-2 text-xs font-mono border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B] disabled:bg-[#F8FAF9]"
            />
          </div>
        </div>

        <div className="flex items-start gap-2.5 pt-2">
          <input
            id="setting-auto-processing"
            type="checkbox"
            disabled={!isAdmin}
            checked={settings.enableAutoProcessing}
            onChange={(e) =>
              setSettings((s) => ({ ...s, enableAutoProcessing: e.target.checked }))
            }
            className="mt-0.5 rounded border-[#CBD5E1] accent-[#14533C]"
          />
          <label
            htmlFor="setting-auto-processing"
            className="text-sm text-[#0F1D2B] cursor-pointer"
          >
            {t('settings.autoProcessingLabel')}
          </label>
        </div>
      </form>

      {/* Hybrid OCR & Trainable Local ML Engine Panel */}
      {mlStatus && (
        <section className="bg-white border border-[#DCE3E0] rounded-lg p-6 space-y-5">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 pb-4 border-b border-[#E5EAE8]">
            <div>
              <h3 className="text-sm font-semibold text-[#0F1D2B] flex items-center gap-2">
                <Cpu className="w-4 h-4 text-[#14533C]" aria-hidden="true" />
                <span>{t('settings.hybridMlHeading')}</span>
              </h3>
              <p className="text-xs text-[#4B5B6B] mt-0.5">
                Clear documents run locally first; unclear scans or low-confidence reads escalate to
                Vision OCR. Officer-verified records retrain the local bilingual Naive Bayes
                classifier and export as JSONL for custom Vision/OCR fine-tuning.
              </p>
            </div>
            {isAdmin && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={retrainingMl}
                  onClick={handleRetrainLocalMl}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#14533C] bg-white border border-[#14533C] hover:bg-[#EBF3EF] rounded-md transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${retrainingMl ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{retrainingMl ? 'Retraining...' : t('settings.retrainBtn')}</span>
                </button>
                <button
                  type="button"
                  disabled={exportingDataset}
                  onClick={handleExportDataset}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {exportingDataset ? 'Exporting...' : t('settings.exportAllBtn')}
                  </span>
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-3.5 rounded-md bg-[#FAFBFB] border border-[#E5EAE8]">
              <p className="text-xs text-[#4B5B6B]">Local Fast-Path Handled</p>
              <p className="mt-1 text-xl font-bold font-mono tabular-nums text-[#0F1D2B]">
                {mlStatus.routingMetrics.localHandledPercent}%
              </p>
              <p className="text-xs text-[#4B5B6B] font-mono tabular-nums mt-0.5">
                {mlStatus.routingMetrics.localFastPathCount} of{' '}
                {mlStatus.routingMetrics.totalProcessedOcr} OCR runs
              </p>
            </div>

            <div className="p-3.5 rounded-md bg-[#FAFBFB] border border-[#E5EAE8]">
              <p className="text-xs text-[#4B5B6B]">Vision Escalated / Direct</p>
              <p className="mt-1 text-xl font-bold font-mono tabular-nums text-[#0F1D2B]">
                {mlStatus.routingMetrics.escalatedToVisionCount} /{' '}
                {mlStatus.routingMetrics.visionDirectCount}
              </p>
              <p className="text-xs text-[#4B5B6B] mt-0.5">
                Vision API:{' '}
                <span
                  className={
                    mlStatus.visionApiConfigured ? 'text-[#15803D] font-medium' : 'text-[#9A3412]'
                  }
                >
                  {mlStatus.visionApiConfigured ? 'Configured' : 'Offline Fallback'}
                </span>
              </p>
            </div>

            <div className="p-3.5 rounded-md bg-[#FAFBFB] border border-[#E5EAE8]">
              <p className="text-xs text-[#4B5B6B]">Local Classifier Model</p>
              <p className="mt-1 text-sm font-semibold font-mono text-[#0F1D2B] truncate">
                {mlStatus.localClassifier.version}
              </p>
              <p className="text-xs text-[#4B5B6B] font-mono tabular-nums mt-1">
                {mlStatus.localClassifier.totalSamples} samples ·{' '}
                {mlStatus.localClassifier.vocabularySize} features
              </p>
            </div>

            <div className="p-3.5 rounded-md bg-[#FAFBFB] border border-[#E5EAE8]">
              <p className="text-xs text-[#4B5B6B]">Officer-Verified Training Pool</p>
              <p className="mt-1 text-xl font-bold font-mono tabular-nums text-[#0F1D2B]">
                {mlStatus.verifiedRecordsAvailableForTraining}
              </p>
              <p className="text-xs text-[#4B5B6B] mt-0.5">
                Last trained {formatDateTime(mlStatus.localClassifier.trainedAt)}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* Administrator OpenAPI 3 Documentation */}
      {isAdmin && (
        <section className="bg-white border border-[#DCE3E0] rounded-lg p-6 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-[#0F1D2B] flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-[#14533C]" aria-hidden="true" />
                <span>{t('settings.apiDocsHeading')}</span>
              </h3>
              <p className="text-xs text-[#4B5B6B] mt-1">{t('settings.apiDocsDesc')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <a
                href="/api/docs?format=html"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#14533C] bg-white border border-[#14533C] hover:bg-[#EBF3EF] rounded-md transition-colors whitespace-nowrap"
              >
                <span>{t('settings.openApiHtmlLink')}</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
              <a
                href="/api/docs"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t('settings.openApiJsonLink')}</span>
              </a>
            </div>
          </div>
        </section>
      )}

      {/* Administrator Pending Access Requests */}
      {isAdmin && (
        <section className="bg-white border border-[#DCE3E0] rounded-lg p-6 space-y-4">
          <div className="pb-4 border-b border-[#E5EAE8] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#0F1D2B]">
                {t('settings.pendingRequestsHeading')}
              </h3>
              <p className="text-xs text-[#4B5B6B] mt-0.5">
                {t('settings.pendingRequestsDesc')}
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-[#4B5B6B] self-start sm:self-auto">
              {pendingRequests.length}
            </span>
          </div>

          {pendingRequests.length === 0 ? (
            <p className="text-xs text-[#4B5B6B]">{t('settings.pendingEmpty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[#E5EAE8] text-xs font-medium text-[#4B5B6B]">
                    <th className="py-2.5 px-3">{t('settings.pendingColName')}</th>
                    <th className="py-2.5 px-3">{t('settings.pendingColEmail')}</th>
                    <th className="py-2.5 px-3">{t('settings.pendingColDept')}</th>
                    <th className="py-2.5 px-3">{t('settings.pendingColDate')}</th>
                    <th className="py-2.5 px-3">{t('settings.pendingColRole')}</th>
                    <th className="py-2.5 px-3 text-right">{t('settings.pendingColActions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5EAE8]">
                  {pendingRequests.map((req) => {
                    const chosenRole = pendingRoleChoices[req.id] ?? 'officer';
                    const isBusy = busyRequestId === req.id;
                    return (
                      <tr key={req.id}>
                        <td className="py-2.5 px-3 text-xs font-semibold text-[#0F1D2B]">
                          {req.fullName}
                        </td>
                        <td className="py-2.5 px-3 text-xs text-[#4B5B6B]">{req.email}</td>
                        <td className="py-2.5 px-3 text-xs text-[#334155]">{req.department}</td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-xs text-[#4B5B6B] whitespace-nowrap">
                          {formatDateTime(req.createdAt)}
                        </td>
                        <td className="py-2.5 px-3">
                          <label htmlFor={`pending-role-${req.id}`} className="sr-only">
                            {t('settings.pendingRoleForLabel', { name: req.fullName })}
                          </label>
                          <select
                            id={`pending-role-${req.id}`}
                            disabled={isBusy}
                            value={chosenRole}
                            onChange={(e) =>
                              setPendingRoleChoices((prev) => ({
                                ...prev,
                                [req.id]: e.target.value as 'officer' | 'reviewer',
                              }))
                            }
                            className="px-2 py-1 text-xs border border-[#CBD5E1] rounded bg-white text-[#0F1D2B]"
                          >
                            <option value="officer">{t('role.officer')}</option>
                            <option value="reviewer">{t('role.reviewer')}</option>
                          </select>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <div className="inline-flex items-center justify-end gap-2">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleApproveRequest(req)}
                              className="px-2.5 py-1 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded transition-colors disabled:opacity-50 whitespace-nowrap"
                            >
                              {t('settings.approveBtn')}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setRejectTarget(req)}
                              className="px-2.5 py-1 text-xs font-medium text-[#B91C1C] bg-white border border-[#FECACA] hover:bg-[#FEF2F2] rounded transition-colors disabled:opacity-50 whitespace-nowrap"
                            >
                              {t('settings.rejectBtn')}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Administrator User & Role Management */}
      {isAdmin && (
        <section className="bg-white border border-[#DCE3E0] rounded-lg p-6 space-y-6">
          <div className="pb-4 border-b border-[#E5EAE8]">
            <h3 className="text-sm font-semibold text-[#0F1D2B]">{t('settings.usersHeading')}</h3>
            <p className="text-xs text-[#4B5B6B] mt-0.5">
              {t('settings.createUserHeading')}
            </p>
          </div>

          <form
            onSubmit={handleCreateUser}
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
          >
            <div>
              <label htmlFor="new-user-name" className="block text-xs font-medium text-[#334155] mb-1">
                {t('settings.userFullNameLabel')}
              </label>
              <input
                id="new-user-name"
                type="text"
                required
                value={newFullName}
                onChange={(e) => setNewFullName(e.target.value)}
                placeholder="Officer Name"
                className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
              />
            </div>
            <div>
              <label htmlFor="new-user-email" className="block text-xs font-medium text-[#334155] mb-1">
                {t('settings.userEmailLabel')}
              </label>
              <input
                id="new-user-email"
                type="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="name@revenue.gov.in"
                className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
              />
            </div>
            <div>
              <label htmlFor="new-user-pass" className="block text-xs font-medium text-[#334155] mb-1">
                {t('settings.userPasswordLabel')}
              </label>
              <input
                id="new-user-pass"
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Initial password"
                className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
              />
            </div>
            <div>
              <label htmlFor="new-user-role" className="block text-xs font-medium text-[#334155] mb-1">
                {t('settings.userRoleLabel')}
              </label>
              <select
                id="new-user-role"
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
                className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
              >
                <option value="officer">{t('role.officer')}</option>
                <option value="reviewer">{t('role.reviewer')}</option>
                <option value="administrator">{t('role.administrator')}</option>
              </select>
            </div>
            <div>
              <label htmlFor="new-user-dept" className="block text-xs font-medium text-[#334155] mb-1">
                {t('settings.userDeptLabel')}
              </label>
              <input
                id="new-user-dept"
                type="text"
                value={newDept}
                onChange={(e) => setNewDept(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
              />
            </div>
            <button
              type="submit"
              disabled={creatingUser}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{creatingUser ? 'Adding...' : t('settings.createUserBtn')}</span>
            </button>
          </form>

          <div className="overflow-x-auto border-t border-[#E5EAE8] pt-4">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E5EAE8] text-xs font-medium text-[#4B5B6B]">
                  <th className="py-2.5 px-3">User</th>
                  <th className="py-2.5 px-3">{t('settings.userDeptLabel')}</th>
                  <th className="py-2.5 px-3">Provider</th>
                  <th className="py-2.5 px-3">{t('settings.userRoleLabel')}</th>
                  <th className="py-2.5 px-3">Created</th>
                  <th className="py-2.5 px-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAE8]">
                {usersList.map((u) => (
                  <tr key={u.id}>
                    <td className="py-2.5 px-3">
                      <p className="text-xs font-semibold text-[#0F1D2B]">{u.fullName}</p>
                      <p className="text-xs text-[#4B5B6B]">{u.email}</p>
                    </td>
                    <td className="py-2.5 px-3 text-xs text-[#334155]">{u.department}</td>
                    <td className="py-2.5 px-3 text-xs text-[#4B5B6B] capitalize">
                      {u.authProvider}
                    </td>
                    <td className="py-2.5 px-3">
                      <label htmlFor={`user-role-${u.id}`} className="sr-only">
                        {t('settings.roleForUserLabel', { name: u.fullName })}
                      </label>
                      <select
                        id={`user-role-${u.id}`}
                        value={u.role}
                        onChange={(e) =>
                          handleToggleUser(u, { role: e.target.value as UserRole })
                        }
                        className="px-2 py-1 text-xs border border-[#CBD5E1] rounded bg-white text-[#0F1D2B]"
                      >
                        <option value="administrator">{formatRoleLabel('administrator')}</option>
                        <option value="officer">{formatRoleLabel('officer')}</option>
                        <option value="reviewer">{formatRoleLabel('reviewer')}</option>
                      </select>
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-xs text-[#4B5B6B]">
                      {formatDateTime(u.createdAt)}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {!u.isActive && u.authProvider === 'google' ? (
                        <div className="inline-flex items-center justify-end gap-2">
                          <span className="text-xs font-medium text-[#9A3412]">Pending Approval</span>
                          <button
                            type="button"
                            disabled={u.id === user?.id}
                            onClick={() => handleToggleUser(u, { isActive: true })}
                            className="px-2.5 py-1 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded transition-colors disabled:opacity-40 whitespace-nowrap"
                          >
                            Approve
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={u.id === user?.id}
                          onClick={() => handleToggleUser(u, { isActive: !u.isActive })}
                          className={`text-xs font-medium hover:underline disabled:opacity-40 ${
                            u.isActive ? 'text-[#15803D]' : 'text-[#B91C1C]'
                          }`}
                        >
                          {u.isActive ? 'Active (Deactivate)' : 'Inactive (Activate)'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Account Password Management (Local Accounts) */}
      {user?.authProvider === 'local' && (
        <section className="bg-white border border-[#DCE3E0] rounded-lg p-6 space-y-4">
          <div className="pb-3 border-b border-[#E5EAE8]">
            <h3 className="text-sm font-semibold text-[#0F1D2B]">Account Security</h3>
            <p className="text-xs text-[#4B5B6B] mt-0.5">
              Update your account password. Changing your password revokes all previously issued
              sessions across devices.
            </p>
          </div>
          <form
            onSubmit={handleChangePassword}
            className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end max-w-2xl"
          >
            <div>
              <label
                htmlFor="current-password"
                className="block text-xs font-medium text-[#334155] mb-1"
              >
                Current Password
              </label>
              <input
                id="current-password"
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
              />
            </div>
            <div>
              <label
                htmlFor="next-password"
                className="block text-xs font-medium text-[#334155] mb-1"
              >
                New Password (min 8)
              </label>
              <input
                id="next-password"
                type="password"
                required
                minLength={8}
                value={nextPassword}
                onChange={(e) => setNextPassword(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-md bg-white text-[#0F1D2B]"
              />
            </div>
            <button
              type="submit"
              disabled={changingPassword}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <span>{changingPassword ? 'Updating...' : 'Update Password'}</span>
            </button>
          </form>
        </section>
      )}

      {/* Honest Scope & Future Roadmap Documentation */}
      <section className="bg-white border border-[#DCE3E0] rounded-lg p-6">
        <h3 className="text-sm font-semibold text-[#0F1D2B] pb-3 border-b border-[#E5EAE8]">
          Implemented Capabilities, Current Limitations &amp; Planned Future Scope
        </h3>
        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-6 text-xs text-[#4B5B6B] leading-relaxed">
          <div className="space-y-2">
            <p className="font-semibold text-[#0F1D2B]">Implemented in This Release</p>
            <ul className="list-disc pl-4 space-y-1">
              <li>PostgreSQL relational storage (9 normalized tables) via Drizzle ORM.</li>
              <li>
                Quality-adaptive preprocessing for both clear and unclear scans (Laplacian focus
                detection, Lanczos3 upscaling, median denoise, gamma &amp; percentile ink
                illumination recovery, deskew, and dual-pass Otsu binarization) preserving
                originals untouched.
              </li>
              <li>
                Tiered Hybrid OCR routing (Hybrid Tiered fast-path, Local-Only offline mode, or
                Vision-First) combining local Tesseract.js WASM for clear scans with automatic
                Vision escalation on unclear scans, non-judicial stamp papers, bilingual sale deeds
                (बैयनामा / विक्रय-पत्र), scanned 300-DPI PDFs, and DOCX embedded images.
              </li>
              <li>
                Trainable local bilingual Multinomial Naive Bayes document classifier (6 Indian
                land-record categories, retrainable from verified PostgreSQL records) and JSONL
                fine-tuning dataset exporter for custom Vision/OCR model training.
              </li>
              <li>
                Bilingual 13-field structured extraction with source traceability and Devanagari
                numeral normalization.
              </li>
              <li>
                Configurable validation rules, possible vs. confirmed duplicate detection, and
                confidence-based human verification routing.
              </li>
              <li>
                Role-based access control (Administrator, Land Record Officer, Reviewer) and
                auditable verification logs.
              </li>
            </ul>
          </div>
          <div className="space-y-2">
            <p className="font-semibold text-[#0F1D2B]">
              Known Limitations &amp; Future Scope (Not Yet Implemented)
            </p>
            <ul className="list-disc pl-4 space-y-1">
              <li>
                Cursive historical handwriting (HTR) requires specialized transformer handwriting
                models; low-confidence entries are automatically routed to human verification.
              </li>
              <li>
                Scanned PDF rasterization processes the first 5 pages per document to keep latency
                bounded.
              </li>
              <li>
                Planned: Additional Indian regional scripts (Marathi Modi, Tamil, Telugu, Kannada,
                Bengali, Gujarati).
              </li>
              <li>
                Planned: GIS cadastral parcel map overlay, mutation lineage graph analysis, digital
                signatures (eSign), and state Bhoomi/Bhulekh API bridges.
              </li>
            </ul>
          </div>
        </div>
      </section>
      <ConfirmDialog
        open={rejectTarget !== null}
        title={t('settings.confirmRejectTitle')}
        message={
          rejectTarget
            ? t('settings.confirmRejectMessage', {
                name: rejectTarget.fullName,
                email: rejectTarget.email,
              })
            : ''
        }
        confirmLabel={t('settings.rejectBtn')}
        confirmVariant="danger"
        busy={rejectTarget !== null && busyRequestId === rejectTarget.id}
        onConfirm={handleConfirmRejectRequest}
        onCancel={() => setRejectTarget(null)}
      />
    </div>
  );
}