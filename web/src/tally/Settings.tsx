import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useRoute } from '../App';
import { ApiKeyCard, AutopilotCard, AutostartCard, DataCard, ImapCard, ModelsCard, NotificationsCard, SecurityCard, SidecarCard, SmtpCard, useSettings } from '../pages/Settings';
import { LinkTabs } from './components';
import { CareerOpsSettingsCard } from './CareerOps';
import './settings.css';

/* Settings, in tabs. The cards keep their logic from pages/Settings.tsx. docs/build/TALLY-PLAN.md, section 5. */

type Tab = 'claude' | 'email' | 'integrations' | 'system';

export default function Settings() {
  const [, params] = useRoute();
  const raw = params.get('tab');
  const tab: Tab = raw === 'email' || raw === 'system' || raw === 'integrations' ? raw : 'claude';
  const { data, isError, refetch } = useSettings();
  const usage = useQuery({ queryKey: ['usage'], queryFn: () => api<{ month: number; byTask: { task: string; model: string; calls: number; cost: number; searches: number }[] }>('/api/usage'), enabled: tab === 'claude' });

  return (
    <div className="t-settings">
      <header className="t-settings-top">
        <h1>Settings</h1>
        <p>Saved on this computer. Keys and passwords are kept in the encrypted vault and never sent back to the browser.</p>
      </header>
      <LinkTabs
        label="Settings"
        current={tab}
        items={[
          { id: 'claude', label: 'Claude and budget', href: '#/settings' },
          { id: 'email', label: 'Email', href: '#/settings?tab=email' },
          { id: 'sources', label: 'Sources', href: '#/settings?sub=sources' },
          { id: 'forms', label: 'Forms', href: '#/settings?sub=forms' },
          { id: 'agents', label: 'API and agents', href: '#/settings?sub=agents' },
          { id: 'integrations', label: 'Integrations', href: '#/settings?tab=integrations' },
          { id: 'system', label: 'System', href: '#/settings?tab=system' },
        ]}
      />
      {isError ? (
        <p className="t-calm" style={{ marginTop: 20 }}>
          Settings could not be loaded.{' '}
          <button type="button" className="t-textbtn" onClick={() => refetch()}>
            Try again
          </button>
        </p>
      ) : !data ? (
        <div className="skeleton" style={{ height: 300, marginTop: 20 }} />
      ) : (
        <div className="t-form">
          {tab === 'claude' ? (
            <>
              <ApiKeyCard />
              <ModelsCard data={data} usage={usage.data} />
            </>
          ) : null}
          {tab === 'email' ? (
            <>
              <SmtpCard />
              <ImapCard />
              <NotificationsCard />
            </>
          ) : null}
          {tab === 'integrations' ? <CareerOpsSettingsCard /> : null}
          {tab === 'system' ? (
            <>
              <AutopilotCard />
              <AutostartCard data={data} />
              <SecurityCard data={data} />
              <SidecarCard />
              <DataCard />
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
