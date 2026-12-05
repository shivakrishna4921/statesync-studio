'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as ToggleGroup from '@radix-ui/react-toggle-group';
import { useShallow } from 'zustand/shallow';
import { comparePosition, fractionalBetween, type AccessibilityState, type ChecklistItem, type ConflictRecord, type MaterializedState, type SyncEvent, type WorkflowStage } from '../engine/index.js';
import { createClientStore } from '../client/store.js';
import type { ChaosIntensity, TransportAdapter } from '../client/transportAdapter.js';
import { runSeededChaos } from '../client/chaosRunner.js';

const DOC_ID = 'inspection-report-1';
const REPORTS = [
  { id: DOC_ID, title: 'Pump Station 7', detail: 'Pump station inspection' },
  { id: 'inspection-report-2', title: 'Water treatment unit', detail: 'Water treatment inspection' },
];
const STAGES: WorkflowStage[] = ['Site', 'Checklist', 'Notes', 'Sign-off'];
const stageDescription: Record<WorkflowStage, string> = {
  Site: 'Confirm the inspection location.',
  Checklist: 'Review safety checks.',
  Notes: 'Record observations.',
  'Sign-off': 'Complete the declaration.',
};
const defaultDeviceName = (deviceId: string) => deviceId.startsWith('browser-tablet-b') ? 'Tablet B' : 'Laptop A';
type RestoreNotice = {
  source: string;
  updatedAt: string;
  stage: WorkflowStage;
  selection: string[];
  accessibility: AccessibilityState;
  activeSection: string | null;
  recoveredCount: number;
  announcement: string;
  restoredAt: number;
};

export default function HomePage() {
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [deviceName, setDeviceName] = useState('Laptop A');

  useEffect(() => {
    const key = 'statesync_device_id';
    const existing = window.localStorage.getItem(key);
    const id = existing ?? `browser-${window.crypto.randomUUID()}`;
    if (!existing) window.localStorage.setItem(key, id);
    const name = window.localStorage.getItem('statesync_device_name') ?? defaultDeviceName(id);
    window.localStorage.setItem('statesync_device_name', name);
    window.localStorage.setItem(`statesync_device_name:${id}`, name);
    setDeviceName(name);
    setDeviceId(id);
  }, []);

  const updateDeviceName = (name: string) => {
    setDeviceName(name);
    window.localStorage.setItem('statesync_device_name', name);
    if (deviceId) window.localStorage.setItem(`statesync_device_name:${deviceId}`, name);
  };

  if (!deviceId) {
    return <main className="app-shell grid min-h-screen place-items-center text-slate-50"><p className="text-base text-slate-300">Preparing local device…</p></main>;
  }
  return <InspectionApp deviceId={deviceId} deviceName={deviceName} onDeviceNameChange={updateDeviceName} />;
}

function InspectionApp({ deviceId, deviceName, onDeviceNameChange }: { deviceId: string; deviceName: string; onDeviceNameChange: (name: string) => void }) {
  const [name, setName] = useState('editor');
  const [password, setPassword] = useState('editor-demo');
  const [message, setMessage] = useState('Sign in to restore an inspection.');
  const [authError, setAuthError] = useState<string | null>(null);
  const [selectedContext, setSelectedContext] = useState<string | null>(null);
  const [reportId, setReportId] = useState(DOC_ID);
  const [shouldLoadSample, setShouldLoadSample] = useState(false);
  const [restoreNotice, setRestoreNotice] = useState<RestoreNotice | null>(null);
  const [resolvedItemId, setResolvedItemId] = useState<string | null>(null);
  const [inspectorExpanded, setInspectorExpanded] = useState(true);
  const inspectorToggleRef = useRef<HTMLButtonElement>(null);
  const resolutionHighlightTimer = useRef<number | null>(null);
  const client = useMemo(() => createClientStore({ docId: reportId, deviceId }), [deviceId, reportId]);
  const snapshot = client.store(useShallow((state) => ({
    status: state.connectionStatus,
    offline: state.offline,
    pending: state.pendingCount,
    conflicts: state.conflicts,
    events: state.recentEvents,
    materialized: state.state,
    role: state.role,
    authMessage: state.authMessage,
    currentDevice: state.deviceId,
    lastSyncAt: state.lastSyncAt,
    latestServerSeq: state.latestServerSeq,
    knownDevices: state.knownDevices,
    reconnectAttempt: state.reconnectAttempt,
  })));
  const report = snapshot.materialized?.document;
  const workspace = snapshot.materialized?.workspaceByDevice[deviceId];
  const contexts = snapshot.materialized
    ? Object.entries(snapshot.materialized.workspaceByDevice).sort(([, a], [, b]) => b.updatedAt.localeCompare(a.updatedAt))
    : [];
  const latestRemote = contexts.find(([sourceDevice, context]) => sourceDevice !== deviceId && context.updatedAt > (workspace?.updatedAt ?? ''));
  const accessibility = workspace?.accessibility;

  useEffect(() => {
    let active = true;
    void client.store.getState().restoreSession()
      .then(() => {
        if (active && client.store.getState().role) setMessage('Saved session restored.');
      })
      .catch((error) => {
        if (active) setMessage(error instanceof Error ? error.message : 'Session restoration failed.');
      });
    const listener = () => { if (navigator.onLine) void client.store.getState().connect(); };
    window.addEventListener('online', listener);
    return () => {
      active = false;
      window.removeEventListener('online', listener);
      client.transport.setOffline(true);
    };
  }, [client]);

  useEffect(() => {
    if (!shouldLoadSample || reportId !== DOC_ID) return;
    setShouldLoadSample(false);
    if (!snapshot.role) void signIn();
  }, [client, reportId, shouldLoadSample, snapshot.role]);

  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)');
    const updateExpanded = () => setInspectorExpanded(media.matches);
    updateExpanded();
    media.addEventListener('change', updateExpanded);
    return () => media.removeEventListener('change', updateExpanded);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.textSize = accessibility?.textSize ?? 'medium';
  }, [accessibility?.textSize]);

  useEffect(() => () => {
    if (resolutionHighlightTimer.current !== null) window.clearTimeout(resolutionHighlightTimer.current);
  }, []);

  useEffect(() => {
    if (snapshot.authMessage) setMessage(snapshot.authMessage);
  }, [snapshot.authMessage]);

  useEffect(() => {
    if (!inspectorExpanded) return;
    const handleEscape = (event: KeyboardEvent) => {
      const inspector = inspectorToggleRef.current?.parentElement;
      if (event.key === 'Escape' && window.matchMedia('(min-width: 1024px)').matches && inspector?.contains(document.activeElement)) {
        setInspectorExpanded(false);
        window.requestAnimationFrame(() => inspectorToggleRef.current?.focus());
      }
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [inspectorExpanded]);

  const capture = async (path: string, value: unknown, kind: 'document' | 'context' = 'document', op: SyncEvent['op'] = 'set') => {
    try {
      await client.store.getState().capture({ kind, path, op, value });
      setMessage(`Saved locally: ${path}`);
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'This change could not be saved.');
      return false;
    }
  };

  const rememberFocus = (itemId: string | null, control: string) => {
    if (snapshot.role === 'viewer') return;
    void client.store.getState().capture({
      kind: 'context',
      path: 'accessibility.focusTarget',
      op: 'set',
      value: { itemId, control },
    }).catch((error: unknown) => {
      setMessage(error instanceof Error ? error.message : 'Focus context could not be saved.');
    });
  };

  const signIn = async () => {
    try {
      await signInAs(name, password);
    } catch (error) {
      const errorText = error instanceof Error ? error.message : 'Sign-in failed.';
      setAuthError(errorText);
      setMessage(errorText);
    }
  };

  const signInAs = async (username: string, accountPassword: string) => {
    await client.store.getState().login(username, accountPassword);
    await client.store.getState().connect();
    setName(username);
    setPassword(accountPassword);
    setAuthError(null);
    setMessage(`Signed in as ${username}.`);
  };

  const quickLogin = (username: string, accountPassword: string) => {
    void signInAs(username, accountPassword).catch((error: unknown) => {
      const errorText = error instanceof Error ? error.message : 'Sign-in failed.';
      setAuthError(errorText);
      setMessage(errorText);
    });
  };

  const registerAccount = async (username: string, accountPassword: string) => {
    try {
      await client.transport.register(username, accountPassword, 'viewer');
      await signInAs(username, accountPassword);
    } catch (error) {
      const errorText = error instanceof Error ? error.message : 'Account creation failed.';
      setAuthError(errorText);
      setMessage(errorText);
    }
  };

  const changeAccountPassword = async (username: string, currentPassword: string, newPassword: string) => {
    try {
      await client.transport.changePassword(username, currentPassword, newPassword);
      await signInAs(username, newPassword);
    } catch (error) {
      const errorText = error instanceof Error ? error.message : 'Password update failed.';
      setAuthError(errorText);
      setMessage(errorText);
    }
  };

  const resumeContext = async (sourceDevice: string) => {
    setSelectedContext(sourceDevice);
    setRestoreNotice(null);
    const source = snapshot.materialized?.workspaceByDevice[sourceDevice];
    if (!source) return;
    if (snapshot.role !== 'viewer') {
      const inputs = [
        { kind: 'context' as const, path: 'stage', op: 'set' as const, value: source.stage },
        { kind: 'context' as const, path: 'selection', op: 'set' as const, value: source.selection },
        { kind: 'context' as const, path: 'accessibility', op: 'set' as const, value: source.accessibility },
        { kind: 'context' as const, path: 'activeSection', op: 'set' as const, value: source.activeSection },
      ];
      try {
        await client.store.getState().captureMany(inputs);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : 'This context could not be restored.');
        return;
      }
      const items = report ? Object.values(report.checklist).sort(comparePosition) : [];
      const selectedIndex = source.selection.length ? items.findIndex((item) => item.id === source.selection[0]) : -1;
      const position = `item ${selectedIndex >= 0 ? selectedIndex + 1 : 0} of ${items.length}`;
      const recoveredCount = inputs.length;
      const announcement = `Restored to ${source.stage}, ${position}. ${recoveredCount} changes recovered.`;
      setRestoreNotice({
        source: sourceDevice,
        updatedAt: source.updatedAt,
        stage: source.stage,
        selection: source.selection,
        accessibility: source.accessibility,
        activeSection: source.activeSection,
        recoveredCount,
        announcement,
        restoredAt: Date.now(),
      });
      setMessage(announcement);
    } else {
      setMessage(`Viewing context from ${friendlyDeviceName(sourceDevice, deviceId, deviceName)} (${sourceDevice}).`);
    }
  };

  const resumeContextAndOpenWorkspace = (sourceDevice: string) => {
    const sourceReducedMotion = snapshot.materialized?.workspaceByDevice[sourceDevice]?.accessibility.reducedMotion
      ?? accessibility?.reducedMotion
      ?? false;
    document.getElementById('workspace-band')?.scrollIntoView({
      behavior: sourceReducedMotion ? 'auto' : 'smooth',
      block: 'start',
    });
    void resumeContext(sourceDevice);
  };

  const resolveConflict = async (conflict: ConflictRecord, side: 'winner' | 'other') => {
    const { winner, other } = conflictDisplayEvents(conflict);
    const event = side === 'winner' ? winner : other;
    const saved = await capture(conflict.path, event.value, 'document', event.op === 'delete' ? 'delete' : 'restore');
    const itemId = conflict.path.match(/^checklist\.([^.]+)/)?.[1] ?? null;
    if (saved && itemId) {
      setResolvedItemId(itemId);
      if (resolutionHighlightTimer.current !== null) window.clearTimeout(resolutionHighlightTimer.current);
      resolutionHighlightTimer.current = window.setTimeout(() => setResolvedItemId(null), 2_000);
    }
    return saved;
  };

  const resetLocal = async () => {
    if (!window.confirm('Clear only this browser’s local StateSync data?')) return;
    try {
      await client.db.delete();
      window.location.reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Local data could not be cleared.');
    }
  };

  const signOut = async () => {
    try {
      await client.db.meta.delete('session');
      client.transport.setOffline(true);
      window.location.reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Sign out failed.');
    }
  };

  const loadSample = () => {
    if (reportId !== DOC_ID) {
      setShouldLoadSample(true);
      setReportId(DOC_ID);
      return;
    }
    if (!snapshot.role) void signIn();
  };

  const mainClasses = `app-shell ${accessibility?.highContrast ? 'high-contrast' : ''} ${accessibility?.reducedMotion ? 'reduced-motion' : ''} ${snapshot.offline ? 'offline-workspace' : ''}`;
  const inspectorProps = {
    status: snapshot.status,
    offline: snapshot.offline,
    pending: snapshot.pending,
    conflicts: snapshot.conflicts,
    events: snapshot.events,
    role: snapshot.role,
    lastSyncAt: snapshot.lastSyncAt,
    latestServerSeq: snapshot.latestServerSeq,
    knownDevices: snapshot.knownDevices,
    reconnectAttempt: snapshot.reconnectAttempt,
    transport: client.transport,
    deviceId,
    deviceName,
    onToggle: (value: boolean) => void client.store.getState().toggleOffline(value),
    onResolve: resolveConflict,
  };

  const activeStage = workspace?.stage ?? report?.stage ?? 'Site';
  const activeStageIndex = STAGES.indexOf(activeStage);
  const moveStage = (offset: -1 | 1) => {
    const nextStage = STAGES[activeStageIndex + offset];
    if (nextStage) void capture('stage', nextStage, 'context');
  };

  return <main className={mainClasses} data-text-size={accessibility?.textSize ?? 'medium'}>
    <a className="skip-link" href="#workspace-band">Skip to report workspace</a>
    <div className="mx-auto max-w-[1500px] px-4 sm:px-6 lg:px-8">
      <TopNavigation
        reportId={reportId}
        setReportId={(id) => { setReportId(id); setSelectedContext(null); setRestoreNotice(null); }}
        deviceId={deviceId}
        deviceName={deviceName}
        onDeviceNameChange={onDeviceNameChange}
        status={snapshot.status}
        offline={snapshot.offline}
        pending={snapshot.pending}
        role={snapshot.role}
        onLoadSample={() => void loadSample()}
        onReset={() => void resetLocal()}
        onToggleOffline={() => void client.store.getState().toggleOffline(!snapshot.offline)}
        onSignIn={() => void signIn()}
        onSignOut={() => void signOut()}
      />

      <section id="resume-band" className="page-band" aria-label="Resume">
        <div className="page-band-content space-y-6">
          <header className="space-y-2">
            <p className="eyebrow">Field inspection workspace</p>
            <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Resume the work, not just the report.</h1>
            <p className="max-w-3xl text-base text-slate-300">A local-first inspection workspace that restores your step, selection, accessibility settings, and unfinished work across devices.</p>
          </header>

          {latestRemote && <ResumeBanner
            sourceDevice={latestRemote[0]}
            sourceStage={latestRemote[1].stage}
            updatedAt={latestRemote[1].updatedAt}
            selection={latestRemote[1].selection}
            items={report ? Object.values(report.checklist).sort(comparePosition) : []}
            deviceId={deviceId}
            deviceName={deviceName}
            onResume={() => resumeContextAndOpenWorkspace(latestRemote[0])}
          />}

          {!snapshot.role && <AccountSignIn
            name={name}
            password={password}
            setName={setName}
            setPassword={setPassword}
            onSignIn={() => void signIn()}
            onQuickLogin={quickLogin}
            authError={authError}
            onRegister={registerAccount}
            onChangePassword={changeAccountPassword}
          />}

          <ContextPanel
            contexts={contexts}
            currentDevice={deviceId}
            deviceName={deviceName}
            selectedContext={selectedContext}
            activeDeviceId={snapshot.materialized?.activeDeviceId ?? null}
            onResume={resumeContextAndOpenWorkspace}
          />

          <ReportList
            reportId={reportId}
            report={report}
            contexts={contexts}
            status={snapshot.status}
            pending={snapshot.pending}
            onSelect={(id) => { setReportId(id); setSelectedContext(null); setRestoreNotice(null); }}
          />
        </div>
      </section>

      <section id="workspace-band" className="page-band" aria-label="Inspection report workspace">
        <div id="report-workspace" className="page-band-content workspace-column space-y-6">
          {report
            ?             <ReportWorkspace report={report} workspace={workspace} role={snapshot.role} capture={capture} rememberFocus={rememberFocus} restoreNotice={restoreNotice} resolvedItemId={resolvedItemId} />
            : <Panel title="Inspection report"><div className="empty-state"><p className="text-lg font-semibold">Your report is ready to restore.</p><p className="mt-2 text-sm text-slate-300">Sign in to pull the Pump Station 7 sample, or use the local controls after your first event is captured.</p></div></Panel>}

          <p className={`text-sm ${authError ? 'auth-error' : 'text-slate-300'}`} role={authError ? 'alert' : restoreNotice ? undefined : 'status'} aria-live={authError ? 'assertive' : restoreNotice ? 'off' : 'polite'}>{message}</p>
          <div className="flex items-center justify-between gap-4">
            <button type="button" className="button-secondary" disabled={!report || snapshot.role === 'viewer' || activeStageIndex === 0} onClick={() => moveStage(-1)}>Previous stage</button>
            <button type="button" className="button-primary" disabled={!report || snapshot.role === 'viewer' || activeStageIndex === STAGES.length - 1} onClick={() => moveStage(1)}>Next stage</button>
          </div>
        </div>
      </section>

      <section id="sync-band" className="page-band" aria-label="Sync">
        <div className="page-band-content">
          <aside aria-label="Sync inspector">
            <button
              ref={inspectorToggleRef}
              type="button"
              className="button-quiet inspector-toggle mb-3"
              aria-expanded={inspectorExpanded}
              aria-controls="desktop-sync-inspector"
              onClick={() => setInspectorExpanded((value) => !value)}
            >
              <span>{inspectorExpanded ? 'Hide sync inspector' : 'Show sync inspector'}</span>
              <span aria-hidden="true">{inspectorExpanded ? '−' : '+'}</span>
            </button>
            {inspectorExpanded && <div id="desktop-sync-inspector" className="inspector-rail"><SyncInspector {...inspectorProps} /></div>}
          </aside>
        </div>
      </section>

      <section id="chaos-band" className="page-band" aria-label="Chaos">
        <div className="page-band-content">
          <ChaosControls transport={client.transport} />
        </div>
      </section>
    </div>
  </main>;
}

function TopNavigation({ reportId, setReportId, deviceId, deviceName, onDeviceNameChange, status, offline, pending, role, onLoadSample, onReset, onToggleOffline, onSignIn, onSignOut }: {
  reportId: string;
  setReportId: (id: string) => void;
  deviceId: string;
  deviceName: string;
  onDeviceNameChange: (name: string) => void;
  status: string;
  offline: boolean;
  pending: number;
  role: 'editor' | 'viewer' | null;
  onLoadSample: () => void;
  onReset: () => void;
  onToggleOffline: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
}) {
  return <nav className="topbar flex flex-wrap items-center justify-between gap-4 py-4" aria-label="Main navigation">
    <a href="#resume-band" className="flex min-h-[44px] items-center gap-3 text-inherit no-underline">
      <span className="brand-mark" aria-hidden="true">SS</span>
      <span><span className="block text-base font-semibold">StateSync Studio</span><span className="block text-sm text-slate-300">Inspection workspace</span></span>
    </a>

    <div className="section-links" aria-label="Page sections">
      <a href="#resume-band">Resume</a>
      <a href="#workspace-band">Workspace</a>
      <a href="#sync-band">Sync</a>
      <a href="#chaos-band">Chaos</a>
    </div>

    <div className="flex flex-wrap items-center gap-2">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild><button type="button" className="menu-trigger">Inspection Report <span aria-hidden="true">⌄</span></button></DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu-content" align="end" sideOffset={6}>
            {REPORTS.map((item) => <DropdownMenu.Item key={item.id} className="menu-item" onSelect={() => setReportId(item.id)}>{item.title}</DropdownMenu.Item>)}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      <label className="sr-only" htmlFor="device-name">Device name</label>
      <input id="device-name" className="field max-w-36" value={deviceName} onChange={(event) => onDeviceNameChange(event.target.value)} onBlur={(event) => onDeviceNameChange(event.target.value.trim() || defaultDeviceName(deviceId))} aria-label="Device name" />
      <span className="max-w-40 truncate font-mono text-xs text-slate-300" title={deviceId}>{deviceId}</span>

      <StatusChip status={status} offline={offline} pending={pending} />
      <button
        type="button"
        className={`offline-toggle ${offline ? 'offline-toggle-active' : ''}`}
        aria-label="Toggle sync offline"
        aria-pressed={offline}
        onClick={onToggleOffline}
      >
        {offline ? 'Offline mode is on' : 'Take sync offline'}
      </button>

      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild><button type="button" className="menu-trigger">Demo tools <span aria-hidden="true">⌄</span></button></DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu-content" align="end" sideOffset={6}>
            <DropdownMenu.Item className="menu-item" onSelect={onLoadSample}>Load sample report</DropdownMenu.Item>
            <DropdownMenu.Item className="menu-item" onSelect={onReset}>Reset local demo</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild><button type="button" className="menu-trigger" aria-label="User menu">Account · {role ?? 'Sign in'} <span aria-hidden="true">⌄</span></button></DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu-content" align="end" sideOffset={6}>
            <DropdownMenu.Label className="menu-item text-slate-300">{role ? `Signed in · ${role}` : 'Not signed in'}</DropdownMenu.Label>
            {role
              ? <DropdownMenu.Item className="menu-item" onSelect={onSignOut}>Sign out</DropdownMenu.Item>
              : <DropdownMenu.Item className="menu-item" onSelect={onSignIn}>Sign in</DropdownMenu.Item>}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  </nav>;
}

function StatusChip({ status, offline, pending }: { status: string; offline: boolean; pending: number }) {
  const kind = offline || status === 'offline' ? 'pending' : status === 'reconnecting' ? 'error' : status === 'syncing' || pending > 0 ? 'pending' : 'saved';
  const label = offline || status === 'offline'
    ? pending > 0 ? `Offline (${pending} changes waiting)` : 'Offline'
    : status === 'syncing' || pending > 0 ? 'Saving...'
      : status === 'reconnecting' ? 'Reconnecting...'
        : 'online · Synced just now';
  return <span className={`status-chip status-${kind}`} role="status" aria-live="polite">
    <StatusIcon kind={kind} />
    <span>{label}</span>
  </span>;
}

function StatusIcon({ kind }: { kind: 'saved' | 'pending' | 'error' | 'neutral' }) {
  const glyph = kind === 'saved' ? '✓' : kind === 'pending' ? '◷' : kind === 'error' ? '!' : '•';
  return <span aria-hidden="true" className="inline-grid h-5 w-5 place-items-center rounded-full border border-current text-xs">{glyph}</span>;
}

function AccountSignIn({ name, password, setName, setPassword, onSignIn, onQuickLogin, authError, onRegister, onChangePassword }: {
  name: string;
  password: string;
  setName: (value: string) => void;
  setPassword: (value: string) => void;
  onSignIn: () => void;
  onQuickLogin: (username: string, password: string) => void;
  authError: string | null;
  onRegister: (username: string, password: string) => Promise<void>;
  onChangePassword: (username: string, currentPassword: string, newPassword: string) => Promise<void>;
}) {
  const [showPassword, setShowPassword] = useState(false);
  const [showAccountTools, setShowAccountTools] = useState(false);
  const [toolMode, setToolMode] = useState<'create' | 'change'>('create');
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [updatedPassword, setUpdatedPassword] = useState('');
  const [showToolPassword, setShowToolPassword] = useState(false);

  return <section className="account-inline" aria-label="Sign in">
    <div className="mb-4">
      <h2 className="text-lg font-semibold">Sign in to sync this inspection</h2>
      <p className="mt-1 text-sm text-slate-300">Local work stays available while you connect your account.</p>
    </div>
    <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
      <label className="field-label" htmlFor="account">Account<input id="account" className="field mt-2" value={name} onChange={(event) => setName(event.target.value)} autoComplete="username" /></label>
      <div>
        <label className="field-label" htmlFor="password">Password</label>
        <div className="password-field-wrap mt-2">
          <input id="password" className="field password-field" type={showPassword ? 'text' : 'password'} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" />
          <button type="button" className="password-toggle" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? 'Hide' : 'Show'} aria-pressed={showPassword}>{showPassword ? 'Hide' : 'Show'}</button>
        </div>
      </div>
      <button className="button-primary" onClick={onSignIn}>Sign in</button>
    </div>
    <div className="mt-4 flex flex-wrap gap-3">
      <button type="button" className="button-primary" onClick={() => onQuickLogin('editor', 'editor-demo')}>Quick Login as Editor</button>
      <button type="button" className="button-secondary" onClick={() => onQuickLogin('viewer', 'viewer-demo')}>Quick Login as Viewer</button>
    </div>
    {authError && <p className="auth-error mt-3" role="alert" aria-live="assertive">{authError}</p>}
    <p className="mt-3 text-sm text-slate-300">Demo accounts: editor/editor-demo · supervisor: viewer/viewer-demo</p>
    <button
      type="button"
      className="button-quiet mt-3"
      aria-expanded={showAccountTools}
      onClick={() => setShowAccountTools((value) => !value)}
    >
      Create new account or change password
    </button>
    {showAccountTools && <div className="mt-4 rounded-xl border border-slate-700 p-4">
      <div className="mb-4 flex flex-wrap gap-2">
        <button type="button" className={toolMode === 'create' ? 'button-primary' : 'button-quiet'} aria-pressed={toolMode === 'create'} onClick={() => setToolMode('create')}>Create account</button>
        <button type="button" className={toolMode === 'change' ? 'button-primary' : 'button-quiet'} aria-pressed={toolMode === 'change'} onClick={() => setToolMode('change')}>Change password</button>
      </div>
      {toolMode === 'create'
        ? <div className="grid gap-3 sm:grid-cols-2">
          <label className="field-label">New username<input className="field mt-2" autoComplete="username" value={newUsername} onChange={(event) => setNewUsername(event.target.value)} /></label>
          <label className="field-label">New password<input className="field mt-2" type={showToolPassword ? 'text' : 'password'} autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></label>
          <p className="self-center text-sm text-slate-300">New accounts have viewer access.</p>
          <div className="flex items-end gap-3">
            <button type="button" className="button-quiet" onClick={() => setShowToolPassword((value) => !value)} aria-label={showToolPassword ? 'Conceal' : 'Reveal'} aria-pressed={showToolPassword}>{showToolPassword ? 'Hide' : 'Show'} password</button>
            <button type="button" className="button-primary" disabled={!newUsername.trim() || newPassword.length < 8} onClick={() => void onRegister(newUsername.trim(), newPassword)}>Create account</button>
          </div>
        </div>
        : <div className="grid gap-3 sm:grid-cols-2">
          <label className="field-label">Current password<input className="field mt-2" type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} /></label>
          <label className="field-label">New password<input className="field mt-2" type="password" autoComplete="new-password" value={updatedPassword} onChange={(event) => setUpdatedPassword(event.target.value)} /></label>
          <p className="self-center text-sm text-slate-300">Changing password for {name || 'the account above'}.</p>
          <button type="button" className="button-primary" disabled={!name.trim() || !currentPassword || updatedPassword.length < 8} onClick={() => void onChangePassword(name.trim(), currentPassword, updatedPassword)}>Update password</button>
        </div>}
    </div>}
  </section>;
}

function ResumeBanner({ sourceDevice, sourceStage, updatedAt, selection, items, deviceId, deviceName, onResume }: {
  sourceDevice: string;
  sourceStage: WorkflowStage;
  updatedAt: string;
  selection: string[];
  items: ChecklistItem[];
  deviceId: string;
  deviceName: string;
  onResume: () => void;
}) {
  const sourceName = friendlyDeviceName(sourceDevice, deviceId, deviceName);
  const selectedIndex = items.findIndex((item) => item.id === selection[0]);
  const location = selection.length ? `item ${selectedIndex >= 0 ? selectedIndex + 1 : selection[0]}` : 'no item selected';
  return <section className="resume-banner" aria-labelledby="resume-heading">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <p className="eyebrow">Resume available</p>
        <h2 id="resume-heading" className="mt-1 text-lg font-semibold">Continue from {sourceName} · {sourceStage}, {location} · {relativeTime(updatedAt)}</h2>
        <p className="mt-1 text-sm text-slate-300">A newer workspace context is available from {sourceDevice}.</p>
        <details className="mt-3">
          <summary className="cursor-pointer text-sm font-semibold text-sky-300">What will be restored</summary>
          <p className="mt-2 text-sm text-slate-300">Your workflow step, selected checklist item, accessibility settings, reading context, and current device focus.</p>
        </details>
      </div>
      <button type="button" className="button-primary" onClick={onResume}>Resume</button>
    </div>
  </section>;
}

function ContextPanel({ contexts, currentDevice, deviceName, selectedContext, activeDeviceId, onResume }: {
  contexts: [string, MaterializedState['workspaceByDevice'][string]][];
  currentDevice: string;
  deviceName: string;
  selectedContext: string | null;
  activeDeviceId: string | null;
  onResume: (deviceId: string) => void;
}) {
  return <Panel title="Resume from a device">
    <p className="mb-4 text-sm text-slate-300">Choose a saved workspace context. Pending offline changes stay on their source device until it reconnects.</p>
    {contexts.length
      ? <div className="grid gap-6 sm:grid-cols-2">{contexts.map(([sourceDevice, context]) => {
        const sourceName = friendlyDeviceName(sourceDevice, currentDevice, deviceName);
        return <button key={sourceDevice} type="button" className={`context-card ${selectedContext === sourceDevice || activeDeviceId === sourceDevice ? 'context-card-active' : ''}`} onClick={() => onResume(sourceDevice)}>
          <span className="font-semibold">{sourceDevice === currentDevice ? `This device · ${sourceName}` : sourceName}</span>
          <span className="text-sm text-slate-300">{context.stage} · {context.selection.length ? `${context.selection.length} selected` : 'No selection'}</span>
          <span className="text-sm text-slate-300">{context.accessibility.highContrast ? 'High contrast' : 'Standard contrast'} · {context.accessibility.textSize} text</span>
          <span className="max-w-full truncate font-mono text-xs text-slate-300" title={sourceDevice}>{sourceDevice}</span>
          {sourceDevice !== currentDevice && <span className="text-sm text-amber-200">Pending offline changes stay on source device</span>}
        </button>;
      })}</div>
      : <p className="empty-state text-sm text-slate-300">Sign in and capture a context to create a resume point.</p>}
  </Panel>;
}

function ReportList({ reportId, report, contexts, status, pending, onSelect }: {
  reportId: string;
  report: MaterializedState['document'] | undefined;
  contexts: [string, MaterializedState['workspaceByDevice'][string]][];
  status: string;
  pending: number;
  onSelect: (id: string) => void;
}) {
  const latestContext = contexts[0];
  return <section aria-label="Inspection reports" className="space-y-3">
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div><p className="eyebrow">Your reports</p><h2 className="text-xl font-semibold">Inspection reports</h2></div>
      <p className="text-sm text-slate-300">{REPORTS.length} reports</p>
    </div>
    <div className="grid gap-6 sm:grid-cols-2">
      {REPORTS.map((item) => {
        const active = item.id === reportId;
        const step = active ? report?.stage ?? latestContext?.[1].stage ?? 'Site' : 'Site';
        const risk = active && report ? report.riskScore.level : 'Not calculated';
        const editedBy = latestContext ? friendlyDeviceName(latestContext[0], '', '') : 'Not edited yet';
        const statusText = pending > 0 ? `${pending} changes waiting` : status === 'online' ? 'Synced just now' : status === 'syncing' ? 'Saving...' : 'Offline';
        const statusKind = pending > 0 || status !== 'online' ? 'pending' : 'saved';
        return <button key={item.id} type="button" aria-label={`${item.title} ${item.detail}`} aria-pressed={active} className={`report-card ${active ? 'report-card-active context-card-active' : ''}`} onClick={() => onSelect(item.id)}>
          <span className="w-full text-base font-semibold">{active && report?.title ? report.title : item.title}</span>
          <span className="text-sm text-slate-300">{item.detail}</span>
          <span className="text-sm text-slate-300">Site: {active && report?.site.name ? report.site.name : item.title}</span>
          <span className="mt-2 text-sm text-slate-300">Active step: {step}</span>
          <span className={`risk-badge ${risk === 'Low' ? 'risk-green' : risk === 'Medium' ? 'risk-amber' : risk === 'High' ? 'risk-red' : 'risk-neutral'}`}>
            <span aria-hidden="true">{risk === 'Low' ? '✓' : risk === 'Medium' ? '!' : risk === 'High' ? '⚠' : '•'}</span>
            <span>Risk: {risk}</span>
          </span>
          <span className="text-sm text-slate-300">Last edited on {editedBy}</span>
          <span className={`status-badge status-${statusKind}`}><StatusIcon kind={statusKind} />{statusText}</span>
        </button>;
      })}
    </div>
  </section>;
}

function ReportWorkspace({ report, workspace, role, capture, rememberFocus, restoreNotice, resolvedItemId }: {
  report: MaterializedState['document'];
  workspace: MaterializedState['workspaceByDevice'][string] | undefined;
  role: 'editor' | 'viewer' | null;
  capture: (path: string, value: unknown, kind?: 'document' | 'context', op?: SyncEvent['op']) => Promise<boolean>;
  rememberFocus: (itemId: string | null, control: string) => void;
  restoreNotice: RestoreNotice | null;
  resolvedItemId: string | null;
}) {
  const readonly = role === 'viewer';
  const [viewerStage, setViewerStage] = useState<WorkflowStage>(workspace?.stage ?? report.stage);
  const stage = readonly ? viewerStage : workspace?.stage ?? report.stage;
  const selectedId = workspace?.selection[0] ?? null;
  const items = Object.values(report.checklist).sort(comparePosition);
  const [newLabel, setNewLabel] = useState('');
  const [siteName, setSiteName] = useState(report.site.name);
  const [notes, setNotes] = useState(report.notes);
  const [evidenceNote, setEvidenceNote] = useState(report.evidenceNote);
  const [declaration, setDeclaration] = useState(report.signOff.declaration);
  useEffect(() => {
    if (readonly) setViewerStage(workspace?.stage ?? report.stage);
  }, [readonly, report.id, report.stage, workspace?.stage]);
  useEffect(() => setSiteName(report.site.name), [report.site.name]);
  useEffect(() => setNotes(report.notes), [report.notes]);
  useEffect(() => setEvidenceNote(report.evidenceNote), [report.evidenceNote]);
  useEffect(() => setDeclaration(report.signOff.declaration), [report.signOff.declaration]);
  useEffect(() => { if (selectedId) document.getElementById(`check-item-${selectedId}`)?.focus(); }, [selectedId]);
  useEffect(() => {
    if (!restoreNotice) return;
    const frame = window.requestAnimationFrame(() => {
      const { itemId, control } = restoreNotice.accessibility.focusTarget;
      let target: HTMLElement | null = null;
      if (itemId) {
        const marker = document.getElementById(`check-item-${itemId}`);
        const row = marker?.closest('.check-row-card');
        if (control === 'selection') target = marker;
        else if (row && control) {
          target = Array.from(row.querySelectorAll<HTMLElement>('[data-focus-control]'))
            .find((element) => element.dataset.focusControl === control) ?? null;
        }
      }
      if (!target && control) {
        target = Array.from(document.querySelectorAll<HTMLElement>('[data-focus-control]'))
          .find((element) => element.dataset.focusControl === control) ?? null;
      }
      if (!target && selectedId) target = document.getElementById(`check-item-${selectedId}`);
      if (!target) target = document.querySelector<HTMLElement>('[data-stage].stage-tab-active');
      target?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [restoreNotice?.restoredAt, selectedId]);
  const addItem = async () => {
    const label = newLabel.trim();
    if (!label) return;
    const last = items.at(-1)?.positionKey ?? null;
    await capture('checklist', { id: `item-${crypto.randomUUID()}`, label, status: 'pass', note: '', positionKey: fractionalBetween(last, null) }, 'document', 'insert');
    setNewLabel('');
  };
  const sampleItem = async () => {
    if (report.checklist['pump-leak']) return;
    await capture('checklist', { id: 'pump-leak', label: 'Check for pump leaks', status: 'pass', note: '', positionKey: 'm' }, 'document', 'insert');
  };

  return <div className="space-y-6">
    {restoreNotice && <section className="restore-banner" aria-labelledby="restore-heading">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 id="restore-heading" className="font-semibold">Restored from {friendlyDeviceName(restoreNotice.source, '', '')} · {relativeTime(restoreNotice.updatedAt)}</h3>
          <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{restoreNotice.announcement}</p>
        </div>
        <details className="restore-details">
          <summary>What was restored</summary>
          <dl className="mt-2 grid gap-2 text-sm text-slate-200">
            <div><dt className="inline font-semibold">Workflow stage: </dt><dd className="inline">{restoreNotice.stage}</dd></div>
            <div><dt className="inline font-semibold">Selected item: </dt><dd className="inline">
              {restoreNotice.selection.length && items.some((item) => item.id === restoreNotice.selection[0])
                ? `${items.findIndex((item) => item.id === restoreNotice.selection[0]) + 1} of ${items.length} · ${items.find((item) => item.id === restoreNotice.selection[0])?.label}`
                : `None · ${items.length} total`}
            </dd></div>
            <div><dt className="inline font-semibold">Accessibility: </dt><dd className="inline">
              {restoreNotice.accessibility.textSize} text · {restoreNotice.accessibility.highContrast ? 'high contrast' : 'standard contrast'} · {restoreNotice.accessibility.reducedMotion ? 'reduced motion' : 'standard motion'}
            </dd></div>
            <div><dt className="inline font-semibold">Recovered fields: </dt><dd className="inline">{restoreNotice.recoveredCount}</dd></div>
          </dl>
        </details>
      </div>
    </section>}

    <section className="panel" aria-labelledby="report-title">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="eyebrow">Inspection report</p>
          <h2 id="report-title" className="mt-1 text-2xl font-semibold">{report.title || report.site.name || (report.id === DOC_ID ? 'Pump Station 7' : 'Untitled site inspection')}</h2>
          <p className="mt-1 text-sm text-slate-300">{report.site.name || 'Site details not entered'} · {readonly ? 'Read-only supervisor view' : 'Inspector editing enabled'}</p>
        </div>
        <RiskScore report={report} />
      </div>
      <ToggleGroup.Root
        type="multiple"
        value={[stage]}
        onValueChange={(values) => {
          const value = values.at(-1);
          if (value && STAGES.includes(value as WorkflowStage)) {
            if (readonly) setViewerStage(value as WorkflowStage);
            else void capture('stage', value, 'context');
          }
        }}
        className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4"
        aria-label="Inspection stages"
      >
        {STAGES.map((item) => <ToggleGroup.Item key={item} value={item} data-stage={item} data-focus-control={`stage:${item}`} onFocus={() => rememberFocus(null, `stage:${item}`)} className={`stage-tab ${stage === item ? 'stage-tab-active' : ''}`}>
          <span className="text-base">{item}</span>
          <span className="mt-1 text-sm font-normal text-slate-300">{stageDescription[item]}</span>
        </ToggleGroup.Item>)}
      </ToggleGroup.Root>
    </section>

    {stage === 'Site' && <Panel title="Site details">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="field-label">Site name<input data-focus-control="site.name" onFocus={() => rememberFocus(null, 'site.name')} className={`field mt-2 ${restoreNotice ? 'restored-field' : ''}`} style={restoreNotice ? { animationDelay: '0ms' } : undefined} value={siteName} disabled={readonly} onChange={(event) => setSiteName(event.target.value)} onBlur={() => void capture('site.name', siteName)} /></label>
        <label className="field-label">Visit date<input data-focus-control="site.visitDate" onFocus={() => rememberFocus(null, 'site.visitDate')} className={`field mt-2 ${restoreNotice ? 'restored-field' : ''}`} style={restoreNotice ? { animationDelay: '55ms' } : undefined} type="date" disabled={readonly} value={report.site.visitDate} onChange={(event) => void capture('site.visitDate', event.target.value)} /></label>
        <label className="field-label sm:col-span-2">Address<input data-focus-control="site.address" onFocus={() => rememberFocus(null, 'site.address')} className={`field mt-2 ${restoreNotice ? 'restored-field' : ''}`} style={restoreNotice ? { animationDelay: '110ms' } : undefined} disabled={readonly} value={report.site.address} onChange={(event) => void capture('site.address', event.target.value)} /></label>
      </div>
    </Panel>}

    {stage === 'Checklist' && <Panel title="Checklist">
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <button className="button-secondary" disabled={readonly} onClick={() => void sampleItem()}>Add sample check</button>
        <label className="field-label min-w-52 flex-1">New checklist item<input className="field mt-2" disabled={readonly} value={newLabel} onChange={(event) => setNewLabel(event.target.value)} placeholder="New checklist item" /></label>
        <button className="button-primary" disabled={readonly || !newLabel.trim()} onClick={() => void addItem()}>Add item</button>
      </div>
      <div className="space-y-6">
        {items.length
          ? items.map((item, index) => <ChecklistRow key={item.id} item={item} selected={item.id === selectedId} readonly={readonly} restored={Boolean(restoreNotice)} resolved={resolvedItemId === item.id} restoreDelay={index * 55} onFocusTarget={(control) => rememberFocus(item.id, control)} onSelect={() => void capture('selection', [item.id], 'context')} onChange={(path, value, op) => void capture(path, value, 'document', op)} />)
          : <div className="empty-state"><p className="font-semibold">No checks yet.</p><p className="mt-2 text-sm text-slate-300">Add the sample check or create the first inspection item.</p></div>}
      </div>
    </Panel>}

    {stage === 'Notes' && <Panel title="Notes and evidence">
      <label className="field-label">Inspection notes<textarea data-focus-control="notes" onFocus={() => rememberFocus(null, 'notes')} className={`field mt-2 min-h-44 ${restoreNotice ? 'restored-field' : ''}`} style={restoreNotice ? { animationDelay: '0ms' } : undefined} disabled={readonly} value={notes} onChange={(event) => setNotes(event.target.value)} onBlur={() => void capture('notes', notes)} /></label>
      <label className="field-label mt-5">Evidence note <span className="font-normal text-slate-300">(text placeholder; no file upload)</span><textarea data-focus-control="evidenceNote" onFocus={() => rememberFocus(null, 'evidenceNote')} className={`field mt-2 min-h-24 ${restoreNotice ? 'restored-field' : ''}`} style={restoreNotice ? { animationDelay: '55ms' } : undefined} disabled={readonly} value={evidenceNote} onChange={(event) => setEvidenceNote(event.target.value)} onBlur={() => void capture('evidenceNote', evidenceNote)} placeholder="Describe where supporting evidence can be found." /></label>
    </Panel>}

    {stage === 'Sign-off' && <Panel title="Sign-off">
      <div className="space-y-4">
        <label className="field-label">Inspector name<input data-focus-control="signOff.inspectorName" onFocus={() => rememberFocus(null, 'signOff.inspectorName')} className={`field mt-2 ${restoreNotice ? 'restored-field' : ''}`} style={restoreNotice ? { animationDelay: '0ms' } : undefined} disabled={readonly} value={report.signOff.inspectorName} onChange={(event) => void capture('signOff.inspectorName', event.target.value)} /></label>
        <label className="field-label">Declaration<textarea data-focus-control="signOff.declaration" onFocus={() => rememberFocus(null, 'signOff.declaration')} className={`field mt-2 min-h-24 ${restoreNotice ? 'restored-field' : ''}`} style={restoreNotice ? { animationDelay: '55ms' } : undefined} disabled={readonly} value={declaration} onChange={(event) => setDeclaration(event.target.value)} onBlur={() => void capture('signOff.declaration', declaration)} /></label>
        <label className="check-row"><input type="checkbox" data-focus-control="signOff.confirmed" onFocus={() => rememberFocus(null, 'signOff.confirmed')} disabled={readonly} checked={report.signOff.confirmed} onChange={(event) => void capture('signOff.confirmed', event.target.checked)} /><span>I confirm that this inspection is ready for supervisor review.</span></label>
      </div>
    </Panel>}

    <AccessibilityBar workspace={workspace} readonly={readonly} capture={capture} rememberFocus={rememberFocus} restoreNotice={restoreNotice} />
  </div>;
}

function ChecklistRow({ item, selected, readonly, restored, resolved, restoreDelay, onFocusTarget, onSelect, onChange }: {
  item: ChecklistItem;
  selected: boolean;
  readonly: boolean;
  restored: boolean;
  resolved: boolean;
  restoreDelay: number;
  onFocusTarget: (control: string) => void;
  onSelect: () => void;
  onChange: (path: string, value: unknown, op?: SyncEvent['op']) => void;
}) {
  const [note, setNote] = useState(item.note);
  useEffect(() => setNote(item.note), [item.note]);
  return <article className={`check-row-card ${selected ? 'check-row-selected' : ''} ${restored ? 'restored-field restore-highlight' : ''} ${resolved ? 'resolution-highlight' : ''}`} style={restored || resolved ? { animationDelay: `${restoreDelay}ms` } : undefined}>
    <div className="flex items-start gap-3">
      <button id={`check-item-${item.id}`} type="button" className="selection-marker" data-focus-control="selection" onFocus={() => onFocusTarget('selection')} aria-label={`Select ${item.label}`} aria-pressed={selected} disabled={readonly} onClick={onSelect}>✓</button>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-semibold">{item.label}</h3>
          <ToggleGroup.Root
            type="single"
            value={item.status}
            onValueChange={(value) => { if (value) onChange(`checklist.${item.id}.status`, value); }}
            className="segmented-group"
            aria-label={`${item.label} status`}
            disabled={readonly}
          >
            <ToggleGroup.Item className="segmented-option" value="pass" data-focus-control="status" onFocus={() => onFocusTarget('status')}>Pass</ToggleGroup.Item>
            <ToggleGroup.Item className="segmented-option" value="fail" data-focus-control="status" onFocus={() => onFocusTarget('status')}>Fail</ToggleGroup.Item>
            <ToggleGroup.Item className="segmented-option" value="na" data-focus-control="status" onFocus={() => onFocusTarget('status')}>Not applicable</ToggleGroup.Item>
          </ToggleGroup.Root>
        </div>
        <label className="field-label mt-4">Note<textarea data-focus-control="note" onFocus={() => onFocusTarget('note')} className="field mt-2 min-h-20" disabled={readonly} value={note} onChange={(event) => setNote(event.target.value)} onBlur={() => onChange(`checklist.${item.id}.note`, note)} placeholder="Add a note for this check" /></label>
        <div className="mt-3 flex justify-end"><button type="button" className="button-danger" data-focus-control="remove" onFocus={() => onFocusTarget('remove')} disabled={readonly} onClick={() => onChange(`checklist.${item.id}`, null, 'delete')}>Remove item</button></div>
      </div>
    </div>
  </article>;
}

function AccessibilityBar({ workspace, readonly, capture, rememberFocus, restoreNotice }: {
  workspace: MaterializedState['workspaceByDevice'][string] | undefined;
  readonly: boolean;
  capture: (path: string, value: unknown, kind?: 'document' | 'context', op?: SyncEvent['op']) => Promise<boolean>;
  rememberFocus: (itemId: string | null, control: string) => void;
  restoreNotice: RestoreNotice | null;
}) {
  const accessibility = workspace?.accessibility;
  return <Panel title="Accessibility and restore context">
    <div className="flex flex-wrap items-center gap-4">
      <label className="field-label">Text size<select data-focus-control="accessibility.textSize" onFocus={() => rememberFocus(null, 'accessibility.textSize')} className={`field mt-2 w-40 ${restoreNotice ? 'restored-field' : ''}`} style={restoreNotice ? { animationDelay: '0ms' } : undefined} disabled={readonly} value={accessibility?.textSize ?? 'medium'} onChange={(event) => void capture('accessibility.textSize', event.target.value, 'context')}>
        <option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option>
      </select></label>
      <label className="check-row"><input type="checkbox" data-focus-control="accessibility.highContrast" onFocus={() => rememberFocus(null, 'accessibility.highContrast')} className={restoreNotice ? 'restored-field' : ''} style={restoreNotice ? { animationDelay: '55ms' } : undefined} disabled={readonly} checked={accessibility?.highContrast ?? false} onChange={(event) => void capture('accessibility.highContrast', event.target.checked, 'context')} />High contrast</label>
      <label className="check-row"><input type="checkbox" data-focus-control="accessibility.reducedMotion" onFocus={() => rememberFocus(null, 'accessibility.reducedMotion')} className={restoreNotice ? 'restored-field' : ''} style={restoreNotice ? { animationDelay: '110ms' } : undefined} disabled={readonly} checked={accessibility?.reducedMotion ?? false} onChange={(event) => void capture('accessibility.reducedMotion', event.target.checked, 'context')} />Reduced motion</label>
    </div>
  </Panel>;
}

function RiskScore({ report }: { report: MaterializedState['document'] }) {
  const kind = report.riskScore.color === 'green' ? 'green' : report.riskScore.color === 'amber' ? 'amber' : 'red';
  const icon = kind === 'green' ? '✓' : kind === 'amber' ? '!' : '⚠';
  return <div className={`risk-badge risk-${kind}`} aria-label={`Live risk: ${report.riskScore.level}`}>
    <span className="text-sm font-semibold">Live risk</span>
    <strong><span aria-hidden="true">{icon} </span>{report.riskScore.level}</strong>
    <span className="text-sm">{report.riskScore.failedCount} failed · {report.riskScore.applicableCount} applicable</span>
  </div>;
}

function SyncInspector({ status, offline, pending, conflicts, events, role, lastSyncAt, latestServerSeq, knownDevices, reconnectAttempt, transport, deviceId, deviceName, onToggle, onResolve }: {
  status: string;
  offline: boolean;
  pending: number;
  conflicts: MaterializedState['conflicts'];
  events: SyncEvent[];
  role: 'editor' | 'viewer' | null;
  lastSyncAt: number | null;
  latestServerSeq: number;
  knownDevices: string[];
  reconnectAttempt: number;
  transport: TransportAdapter;
  deviceId: string;
  deviceName: string;
  onToggle: (value: boolean) => void;
  onResolve: (conflict: ConflictRecord, side: 'winner' | 'other') => Promise<boolean>;
}) {
  const [preview, setPreview] = useState<ConflictRecord | null>(null);
  const [undoConflict, setUndoConflict] = useState<ConflictRecord | null>(null);
  const previewEvents = preview ? conflictDisplayEvents(preview) : null;
  const openConflictCount = conflicts.filter((conflict) => conflict.status === 'open').length;
  return <>
    <Panel title="Sync inspector">
      <div className="grid grid-cols-2 gap-3">
        <Metric label="Connection" value={status === 'online' ? 'Online' : status === 'syncing' ? 'Saving...' : status === 'reconnecting' ? 'Reconnecting' : 'Offline'} />
        <Metric label="Queue" value={`${pending} waiting`} />
        <Metric label="Open conflicts" value={String(openConflictCount)} />
        <Metric label="Role" value={role ?? 'signed out'} />
        <Metric label="Server sequence" value={String(latestServerSeq)} />
        <Metric label="Last sync" value={lastSyncAt ? new Date(lastSyncAt).toLocaleTimeString() : 'Not yet'} />
      </div>
      <p className="mt-4 text-sm text-slate-300">This device: {deviceName}</p>
      <p className="mt-1 truncate font-mono text-xs text-slate-300" title={deviceId}>Device: {deviceId}</p>
      <div className="mt-3">
        <p className="field-label">Known devices</p>
        <ul className="mt-2 space-y-2">
          {knownDevices.length
            ? knownDevices.map((id) => <li key={id} className="flex min-w-0 flex-col gap-1">
              <span className="text-sm text-slate-200">{friendlyDeviceName(id, deviceId, deviceName)}</span>
              <span className="truncate font-mono text-xs text-slate-300" title={id}>{id}</span>
            </li>)
            : <li className="text-sm text-slate-300">No other devices yet.</li>}
        </ul>
      </div>
      {reconnectAttempt > 0 && <p className="mt-3 text-sm text-amber-200">Reconnect backoff scheduled: {reconnectAttempt} ms. Local edits remain available.</p>}
      <button type="button" className={`mt-4 w-full ${offline ? 'button-secondary' : 'button-primary'}`} onClick={() => onToggle(!offline)} aria-pressed={offline}>
        {offline ? 'Offline mode is on' : 'Take sync offline'}
      </button>

      {conflicts.length > 0 && <div className="mt-5 space-y-3">
        <div className="rounded-xl border border-rose-700 bg-rose-950 p-4">
          <p className="font-semibold text-rose-100"><StatusIcon kind={openConflictCount ? 'error' : 'saved'} /> {openConflictCount ? `${openConflictCount} conflict${openConflictCount === 1 ? '' : 's'} to review` : `${conflicts.length} resolved conflict${conflicts.length === 1 ? '' : 's'} in history`}</p>
          <p className="mt-2 text-sm text-rose-100">{openConflictCount ? 'The winning value is preserved; review the other value before restoring it.' : 'Resolved values remain available to inspect and restore.'}</p>
        </div>
        {conflicts.slice(0, 3).map((conflict) => <ConflictSummary
          key={conflict.id}
          conflict={conflict}
          currentDevice={deviceId}
          deviceName={deviceName}
          role={role}
          onPreview={() => setPreview(conflict)}
          onRestore={async () => {
            if (await onResolve(conflict, 'other')) setUndoConflict(conflict);
          }}
        />)}
      </div>}

      {undoConflict && <div className="mt-4 rounded-xl border border-sky-700 bg-sky-950 p-4" role="status">
        <p className="text-sm text-slate-100">Conflict choice saved.</p>
        <button type="button" className="button-quiet mt-3 w-full" onClick={async () => {
          if (await onResolve(undoConflict, 'winner')) setUndoConflict(null);
        }}>Undo</button>
      </div>}

      <section className="mt-5" aria-labelledby="event-feed-heading">
        <h3 id="event-feed-heading" className="field-label">Recent events</h3>
        <div className="mt-2 max-h-60 space-y-1 overflow-auto" aria-live="polite">
          {events.length
            ? events.slice(-10).reverse().map((event) => <div className="event-line" key={event.event_id}>
              <span className="max-w-40 truncate" title={event.path}>{event.path}</span>
              <span className="max-w-36 truncate font-mono text-xs" title={event.device_id}>{friendlyDeviceName(event.device_id, deviceId, deviceName)} · {event.device_id}</span>
            </div>)
            : <p className="text-sm text-slate-300">No local events yet.</p>}
        </div>
      </section>
    </Panel>

    <Dialog.Root open={Boolean(preview)} onOpenChange={(open) => { if (!open) setPreview(null); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-xl font-semibold">Conflict preview</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-slate-300">Compare both values and choose which value to keep.</Dialog.Description>
            </div>
            <Dialog.Close asChild><button type="button" className="button-quiet" aria-label="Close conflict preview">Close</button></Dialog.Close>
          </div>
          {preview && previewEvents && <div className="mt-5 grid gap-4 md:grid-cols-2">
            <ConflictValue
              label="Winning value"
              event={previewEvents.winner}
              winner
              currentDevice={deviceId}
              deviceName={deviceName}
              disabled={role !== 'editor'}
              onKeep={async () => {
                if (await onResolve(preview, 'winner')) {
                  setUndoConflict(preview);
                  setPreview(null);
                }
              }}
            />
            <ConflictValue
              label="Other value"
              event={previewEvents.other}
              winner={false}
              currentDevice={deviceId}
              deviceName={deviceName}
              disabled={role !== 'editor'}
              onKeep={async () => {
                if (await onResolve(preview, 'other')) {
                  setUndoConflict(preview);
                  setPreview(null);
                }
              }}
            />
          </div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </>;
}

function ConflictSummary({ conflict, currentDevice, deviceName, role, onPreview, onRestore }: {
  conflict: ConflictRecord;
  currentDevice: string;
  deviceName: string;
  role: 'editor' | 'viewer' | null;
  onPreview: () => void;
  onRestore: () => void;
}) {
  const { winner, other } = conflictDisplayEvents(conflict);
  const winnerDevice = friendlyDeviceName(winner.device_id, currentDevice, deviceName);
  const loserDevice = friendlyDeviceName(other.device_id, currentDevice, deviceName);
  return <div className={`conflict-card ${conflict.status === 'resolved' ? 'conflict-card-resolved' : ''}`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="max-w-full truncate font-mono text-xs text-rose-200" title={conflict.path}>{conflict.path}</span>
      <span className="status-badge status-neutral">{conflict.status === 'resolved' ? 'Choice saved' : conflict.reason.replace('-', ' ')}</span>
    </div>
    <div className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
      <div className="conflict-version">
        <p className="font-semibold text-emerald-200">Winning value · {winnerDevice}</p>
        <time className="mt-1 block text-xs text-slate-300" dateTime={new Date(eventTimestamp(winner.hlc)).toISOString()}>{formatEventTimestamp(winner.hlc)}</time>
        <p className="mt-2 break-words text-slate-100">{formatConflictValue(winner.value)}</p>
      </div>
      <div className="conflict-version">
        <p className="font-semibold text-rose-200">Other value · {loserDevice}</p>
        <time className="mt-1 block text-xs text-slate-300" dateTime={new Date(eventTimestamp(other.hlc)).toISOString()}>{formatEventTimestamp(other.hlc)}</time>
        <p className="mt-2 break-words text-slate-100">{formatConflictValue(other.value)}</p>
      </div>
    </div>
    {conflict.status === 'resolved' && <details className="superseded-history mt-3">
      <summary>Previous / superseded value</summary>
      <p className="mt-2 text-sm text-slate-200">{formatConflictValue(other.value)}</p>
      <p className="mt-1 text-xs text-slate-300">From {loserDevice} · {formatEventTimestamp(other.hlc)}</p>
    </details>}
    <div className="mt-3 grid gap-2 sm:grid-cols-2">
      <button type="button" className="button-quiet" onClick={onPreview}>Preview conflict</button>
      <button type="button" className="button-secondary" disabled={role === 'viewer' || conflict.reason === 'delete-wins'} onClick={onRestore}>
        {conflict.reason === 'delete-wins' ? 'Review deleted item' : conflict.status === 'resolved' ? 'Restore superseded value' : 'Restore other value'}
      </button>
    </div>
  </div>;
}

function ConflictValue({ label, event, winner, currentDevice, deviceName, disabled, onKeep }: {
  label: string;
  event: SyncEvent;
  winner: boolean;
  currentDevice: string;
  deviceName: string;
  disabled: boolean;
  onKeep: () => void | Promise<void>;
}) {
  return <section className="conflict-card flex flex-col gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{label}</h3>
      {winner && <span className="status-badge status-saved"><StatusIcon kind="saved" />Winner</span>}
    </div>
    <p className="text-base font-semibold text-slate-100">{winner ? 'Winning value' : 'Other value'} · {friendlyDeviceName(event.device_id, currentDevice, deviceName)}</p>
    <p className="truncate font-mono text-xs text-slate-300" title={event.device_id}>{event.device_id}</p>
    <time className="text-sm font-semibold text-slate-200" dateTime={new Date(eventTimestamp(event.hlc)).toISOString()}>{formatEventTimestamp(event.hlc)}</time>
    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-slate-950 p-3 text-sm text-slate-100">{formatConflictValue(event.value)}</pre>
    <button type="button" className={winner ? 'button-primary' : 'button-secondary'} disabled={disabled} onClick={onKeep}>Keep this one</button>
  </section>;
}

function ChaosControls({ transport }: { transport: TransportAdapter }) {
  const [enabled, setEnabled] = useState(false);
  const [intensity, setIntensity] = useState<ChaosIntensity>('low');
  const [seed, setSeed] = useState('417');
  const [stats, setStats] = useState(transport.getChaosStats());
  const [result, setResult] = useState<ReturnType<typeof runSeededChaos> | null>(null);
  useEffect(() => {
    const timer = window.setInterval(() => setStats(transport.getChaosStats()), 500);
    return () => window.clearInterval(timer);
  }, [transport]);

  const toggle = (value: boolean) => {
    setEnabled(value);
    transport.setChaos(value ? { enabled: true, intensity, seed: Number(seed) || 417 } : null);
    setStats(transport.getChaosStats());
  };
  const run = () => setResult(runSeededChaos(Number(seed) || 417, 80));
  const firstHash = result?.deviceHash.split('/')[0] ?? '';
  const secondHash = result?.deviceHash.split('/')[1] ?? firstHash;
  const duration = result ? result.elapsedMs < 1000 ? `${result.elapsedMs.toFixed(1)} ms` : `${(result.elapsedMs / 1000).toFixed(2)} s` : '';

  return <section className="chaos-panel panel" aria-labelledby="chaos-heading">
    <div className="flex items-center justify-between gap-3">
      <div><h3 id="chaos-heading" className="font-semibold">Chaos mode</h3><p className="mt-1 text-sm text-slate-300">Inject seeded transport faults and test convergence.</p></div>
      <button type="button" className={enabled ? 'button-primary' : 'button-quiet'} onClick={() => toggle(!enabled)} aria-pressed={enabled}>{enabled ? 'On' : 'Off'}</button>
    </div>
    <div className="mt-4 grid grid-cols-2 gap-3">
      <label className="field-label">Intensity<select className="field mt-2" value={intensity} onChange={(event) => {
        const next = event.target.value as ChaosIntensity;
        setIntensity(next);
        if (enabled) transport.setChaos({ enabled: true, intensity: next, seed: Number(seed) || 417 });
      }}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>
      <label className="field-label">Seed<input className="field mt-2" value={seed} onChange={(event) => setSeed(event.target.value)} onBlur={() => {
        if (enabled) transport.setChaos({ enabled: true, intensity, seed: Number(seed) || 417 });
      }} /></label>
    </div>
    <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Live transport fault counters">
      <Metric label="Delayed" value={String(stats.delayed)} />
      <Metric label="Dropped" value={String(stats.dropped)} />
      <Metric label="Duplicated" value={String(stats.duplicated)} />
      <Metric label="Reordered" value={String(stats.reordered)} />
    </div>
    <button type="button" className="button-primary mt-4 w-full" aria-label="Run 80-operation convergence test" onClick={run}>Run Chaos Test</button>
    {result && <section className="mt-4 rounded-xl border border-sky-700 bg-sky-950/70 p-4" aria-label="Chaos test result" role="status">
      <p className={`font-semibold ${result.converged ? 'text-emerald-200' : 'text-rose-200'}`}>
        <StatusIcon kind={result.converged ? 'saved' : 'error'} />
        {result.converged ? `Converged successfully · ${duration}` : `Convergence mismatch · ${duration}`}
      </p>
      <p className="mt-2 text-sm text-slate-300">{result.operations} randomized operations · {result.delivered} deliveries · {result.dropped} recovered drops</p>
      <div className="mt-4 grid gap-3">
        <div><p className="mb-1 text-sm text-slate-300">Laptop A state hash</p><code className="hash-value font-mono text-xs text-slate-100" title={firstHash}>{firstHash}</code></div>
        <div><p className="mb-1 text-sm text-slate-300">Tablet B state hash</p><code className="hash-value font-mono text-xs text-slate-100" title={secondHash}>{secondHash}</code></div>
        <p className="text-sm text-slate-300">{result.converged ? 'Both devices have matching state hashes.' : `Reference state hash: ${result.referenceHash}`}</p>
      </div>
    </section>}
    <section className="mt-5" aria-labelledby="chaos-fault-log-heading">
      <h4 id="chaos-fault-log-heading" className="field-label">Live fault log</h4>
      <ol className="fault-log mt-2" aria-live="polite" aria-relevant="additions">
        {stats.recentFaults.length
          ? stats.recentFaults.map((fault) => <li className="fault-log-entry" key={fault.id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="capitalize">{fault.type}</strong>
              <time dateTime={fault.recordedAt}>{new Date(fault.recordedAt).toLocaleTimeString()}</time>
            </div>
            <p className="mt-1 break-words font-mono text-xs">{fault.target}</p>
            <p className="mt-1 text-xs">{fault.status}</p>
          </li>)
          : <li className="empty-state text-sm text-slate-300">Enable Chaos mode and sync edits to watch transport faults here.</li>}
      </ol>
    </section>
  </section>;
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="panel"><h2 className="panel-title">{title}</h2>{children}</section>;
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="metric"><span>{label}</span><strong>{value}</strong></div>;
}

function friendlyDeviceName(deviceId: string, currentDeviceId: string, currentDeviceName: string): string {
  if (deviceId === currentDeviceId && currentDeviceName) return currentDeviceName;
  if (deviceId === 'editor-laptop') return 'Laptop A';
  if (deviceId === 'viewer-tablet') return 'Tablet B';
  if (deviceId.startsWith('browser-laptop-a')) return 'Laptop A';
  if (deviceId.startsWith('browser-tablet-b')) return 'Tablet B';
  if (typeof window !== 'undefined') {
    const alias = window.localStorage.getItem(`statesync_device_name:${deviceId}`);
    if (alias) return alias;
  }
  return deviceId === currentDeviceId ? 'This device' : `Other device ${deviceId.replace(/^browser-/, '').slice(-6)}`;
}

function conflictDisplayEvents(conflict: ConflictRecord): { winner: SyncEvent; other: SyncEvent } {
  if (!conflict.resolution_event) return { winner: conflict.winner_event, other: conflict.loser_event };
  const selectedLoser = JSON.stringify(conflict.resolution_event.value) === JSON.stringify(conflict.loser_event.value);
  return {
    winner: conflict.resolution_event,
    other: selectedLoser ? conflict.winner_event : conflict.loser_event,
  };
}

function eventTimestamp(hlc: string): number {
  const timestamp = Number(hlc.slice(0, 13));
  return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : Date.now();
}

function relativeTime(timestamp: string): string {
  if (!timestamp) return 'just now';
  const minutes = Math.max(0, Math.floor((Date.now() - eventTimestamp(timestamp)) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes === 1) return '1 min ago';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? '1 hr ago' : `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 day ago' : `${days} days ago`;
}

function formatEventTimestamp(hlc: string): string {
  return new Date(eventTimestamp(hlc)).toISOString();
}

function formatConflictValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
}
