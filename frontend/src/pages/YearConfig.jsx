import { useCallback, useEffect, useState, useRef } from 'react';
import { AlertTriangle, Lock, Save, ShieldCheck, Snowflake } from 'lucide-react';
import AdminLayout from '../components/layout/AdminLayout';
import { Card, Badge } from '../components/ui/Card';
import { Input } from '../components/ui/FormField';
import Button from '../components/ui/Button';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import { PageLoader, ErrorBanner } from '../components/ui/States';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { yearConfigApi, ApiError } from '../api/client';
import { defaultYearConfig, mergeYearConfig } from './year-config/defaults';
import { validateYearConfig } from './year-config/validate';
import AgeGroupsCard from './year-config/AgeGroupsCard';
import LimitsCard from './year-config/LimitsCard';
import PaymentDeadlinesCard from './year-config/PaymentDeadlinesCard';
import VenuesCard from './year-config/VenuesCard';
import GradingCard from './year-config/GradingCard';
import DivergenceCard from './year-config/DivergenceCard';
import BrandingCard from './year-config/BrandingCard';
import BoardListsCard from './year-config/BoardListsCard';

const CURRENT_YEAR = new Date().getFullYear();

export default function YearConfig() {
  const { token } = useAuth();
  const { showToast } = useToast();

  const [year, setYear] = useState(CURRENT_YEAR);
  const [config, setConfig] = useState(defaultYearConfig(CURRENT_YEAR));
  const [loading, setLoading] = useState(true);
  const venuesRef = useRef(null);
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [uploadingField, setUploadingField] = useState(null);
  const [confirmAction, setConfirmAction] = useState(null); // 'publish' | 'freeze' | null

  const loadConfig = useCallback(
    async (targetYear) => {
      setLoading(true);
      setLoadError(null);
      try {
        const data = await yearConfigApi.get(token, targetYear);
        setConfig(mergeYearConfig(targetYear, data));
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          // No config saved yet for this year — start fresh, that's expected.
          setConfig(defaultYearConfig(targetYear));
        } else {
          setLoadError(err.message);
        }
      } finally {
        setLoading(false);
      }
    },
    [token],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadConfig(year);
  }, [year, loadConfig]);

  const { errors, warnings } = validateYearConfig(config);
  const hasErrors = Object.keys(errors).length > 0;

  const handleUpload = async (field, file) => {
    if (!file) {
      setConfig((c) => ({ ...c, assets: { ...c.assets, [field]: { url: null, name: null } } }));
      return;
    }
    setUploadingField(field);
    try {
      const result = await yearConfigApi.uploadAsset(token, field, file);
      setConfig((c) => ({
        ...c,
        assets: { ...c.assets, [field]: { url: result.url, name: result.name || file.name } },
      }));
      showToast(`${file.name} uploaded.`, 'success');
    } catch (err) {
      showToast(err.message || 'Upload failed.', 'error');
    } finally {
      setUploadingField(null);
    }
  };

  // Deadlines are edited as a plain date; store them as the END of that day in
  // Bahrain time (UTC+3, no DST) so the cut-off is 23:59 local AND every screen
  // shows the same calendar date. Without the explicit +03:00 the server (UTC)
  // stored 23:59Z, which displays as the next day in Bahrain. Bare 'YYYY-MM-DD'
  // (or any loaded timestamp) is normalised here, at save time.
  const persistConfig = async () => {
    const payload = { ...config };
    for (const f of ['reg_deadline', 'team_reg_deadline', 'team_member_deadline', 'teacher_name_deadline', 'portal_close_at']) {
      const v = payload[f];
      payload[f] = v ? `${String(v).slice(0, 10)}T23:59:59+03:00` : null;
    }
    await yearConfigApi.update(token, payload);
  };

  // Save everything on the page WITHOUT publishing — the only other way to
  // persist was "Publish Config", which is disabled until event dates are set,
  // so partial edits (e.g. registration deadlines) could never be saved.
  const handleSave = async () => {
    setSaving(true);
    try {
      await persistConfig();
      const venuesOk = await venuesRef.current?.save(); // Save changes also persists the Venues card
      if (venuesOk === false)
        showToast('Settings saved, but the venues could not be saved — check the Venues card.', 'error');
      else
        showToast('Configuration saved.', 'success');
      await loadConfig(year); // re-read so the form reflects exactly what persisted
    } catch (err) {
      showToast(err.message || 'Could not save the configuration.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handlePublish = async () => {
    setSaving(true);
    try {
      await persistConfig();
      await yearConfigApi.publish(token, config);
      setConfig((c) => ({ ...c, status: 'published' }));
      showToast(`Year ${config.year} configuration published.`, 'success');
      setConfirmAction(null);
    } catch (err) {
      showToast(err.message || 'Could not publish the configuration.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleFreeze = async () => {
    setSaving(true);
    try {
      await yearConfigApi.freezeRegistrations(token);
      setConfig((c) => ({ ...c, registrations_frozen: true }));
      showToast('Registrations are now frozen.', 'success');
      setConfirmAction(null);
    } catch (err) {
      showToast(err.message || 'Could not freeze registrations.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AdminLayout
      title="Year Setup"
      subtitle="Every annual parameter lives here — nothing about ages, points, or branding is hard-coded."
      actions={
        <>
          <Button
            variant="primary"
            icon={Save}
            loading={saving}
            onClick={handleSave}
          >
            Save changes
          </Button>
          <Button
            variant="outline"
            icon={Snowflake}
            disabled={config.registrations_frozen}
            onClick={() => setConfirmAction('freeze')}
          >
            {config.registrations_frozen ? 'Registrations frozen' : 'Freeze Registrations'}
          </Button>
          <Button
            variant="gold"
            icon={ShieldCheck}
            disabled={hasErrors}
            onClick={() => setConfirmAction('publish')}
          >
            Publish Config
          </Button>
        </>
      }
    >
      <div className="mx-auto flex max-w-5xl flex-col gap-5">
        <Card>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex flex-wrap items-end gap-4">
              <Input
                label="Contest year"
                type="number"
                value={year}
                onChange={(e) => setYear(Number(e.target.value) || CURRENT_YEAR)}
                className="w-32"
              />
              <Input
                label="Event start date"
                type="date"
                value={config.event_start_date}
                error={errors.event_start_date}
                onChange={(e) => setConfig({ ...config, event_start_date: e.target.value })}
                className="w-44"
              />
              <Input
                label="Event end date"
                type="date"
                value={config.event_end_date}
                error={errors.event_end_date}
                onChange={(e) => setConfig({ ...config, event_end_date: e.target.value })}
                className="w-44"
              />
              <Input
                label="Registration deadline"
                type="date"
                value={(config.reg_deadline || '').slice(0, 10)}
                onChange={(e) => setConfig({ ...config, reg_deadline: e.target.value })}
                className="w-44"
              />
              <Input
                label="Team registration deadline"
                type="date"
                value={(config.team_reg_deadline || '').slice(0, 10)}
                onChange={(e) => setConfig({ ...config, team_reg_deadline: e.target.value })}
                className="w-44"
              />
              <Input
                label="Team member details deadline"
                type="date"
                value={(config.team_member_deadline || '').slice(0, 10)}
                onChange={(e) => setConfig({ ...config, team_member_deadline: e.target.value })}
                className="w-44"
              />
              <Input
                label="Teacher-name deadline"
                type="date"
                value={(config.teacher_name_deadline || '').slice(0, 10)}
                onChange={(e) => setConfig({ ...config, teacher_name_deadline: e.target.value })}
                className="w-44"
              />
              <Input
                label="Close portals after (ITS closed)"
                type="date"
                value={(config.portal_close_at || '').slice(0, 10)}
                onChange={(e) => setConfig({ ...config, portal_close_at: e.target.value })}
                className="w-44"
              />
            </div>
            <div className="mt-1">
              <label className="mb-1 block text-xs font-medium text-slate-500">
                Closed message (shown on parent, participant, judge &amp; public pages after the date above)
              </label>
              <textarea
                rows={2}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy-300"
                placeholder="The Indian Talent Scan is now closed for this year. Please contact the KCA officials for any further assistance."
                value={config.portal_closed_message || ''}
                onChange={(e) => setConfig({ ...config, portal_closed_message: e.target.value })}
              />
              <p className="mt-1 text-[11px] text-slate-400">Leave the date blank to keep all portals open. The admin dashboard is never affected. Closing locks new logins and anyone already signed in.</p>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone={config.status === 'published' ? 'success' : 'neutral'}>
                {config.status === 'published' ? 'Published' : 'Draft'}
              </Badge>
              {config.registrations_frozen && (
                <Badge tone="navy">
                  <Lock size={11} /> Registrations frozen
                </Badge>
              )}
            </div>
          </div>
        </Card>

        {loadError && <ErrorBanner message={loadError} onRetry={() => loadConfig(year)} />}

        {warnings.length > 0 && (
          <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <AlertTriangle size={18} className="mt-0.5 shrink-0" />
            <ul className="list-inside list-disc space-y-0.5">
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </div>
        )}

        {loading ? (
          <PageLoader label={`Loading configuration for ${year}…`} />
        ) : (
          <>
            <AgeGroupsCard
              ageGroups={config.age_groups}
              errors={errors}
              onChange={(age_groups) => setConfig({ ...config, age_groups })}
            />
            <LimitsCard config={config} errors={errors} onChange={setConfig} />
            <PaymentDeadlinesCard config={config} errors={errors} onChange={setConfig} />
            <VenuesCard ref={venuesRef} />
            <GradingCard config={config} errors={errors} onChange={setConfig} />
            <DivergenceCard config={config} errors={errors} onChange={setConfig} />
            <BrandingCard config={config} onChange={setConfig} onUpload={handleUpload} uploadingField={uploadingField} />

            <BoardListsCard />
          </>
        )}
      </div>

      <ConfirmDialog
        open={confirmAction === 'publish'}
        title={`Publish the ${config.year} configuration?`}
        description="This makes the parameters live for registration, judging, and every generated PDF. You can still edit and re-publish later."
        confirmLabel="Publish"
        variant="gold"
        loading={saving}
        onConfirm={handlePublish}
        onCancel={() => setConfirmAction(null)}
      />
      <ConfirmDialog
        open={confirmAction === 'freeze'}
        title="Freeze registrations?"
        description="No new participants or event additions will be accepted until this is lifted. Existing registrations are unaffected."
        confirmLabel="Freeze registrations"
        variant="danger"
        loading={saving}
        onConfirm={handleFreeze}
        onCancel={() => setConfirmAction(null)}
      />
    </AdminLayout>
  );
}
