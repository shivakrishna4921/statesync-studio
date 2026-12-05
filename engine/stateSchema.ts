export type WorkflowStage = 'Site' | 'Checklist' | 'Notes' | 'Sign-off';
export type EventKind = 'document' | 'context';
export type EventOp = 'set' | 'delete' | 'insert' | 'move' | 'restore';
export type HlcTimestamp = string;
export type SeenVector = Record<string, number>;
export type ChecklistStatus = 'pass' | 'fail' | 'na';

export interface SyncEvent {
  event_id: string;
  device_id: string;
  device_seq: number;
  hlc: HlcTimestamp;
  seen: SeenVector;
  doc_id: string;
  kind: EventKind;
  path: string;
  op: EventOp;
  value: unknown;
  server_seq: number | null;
}

export interface SiteDetails { name: string; address: string; visitDate: string; }
export interface ChecklistItem { id: string; label: string; status: ChecklistStatus; note: string; positionKey: string; }
export interface SignOffState { inspectorName: string; declaration: string; confirmed: boolean; }
export interface RiskScore { level: 'Low' | 'Medium' | 'High'; color: 'green' | 'amber' | 'red'; failedCount: number; applicableCount: number; }
export interface InspectionReport {
  id: string;
  title: string;
  stage: WorkflowStage;
  site: SiteDetails;
  checklist: Record<string, ChecklistItem>;
  checklistTombstones: Record<string, SyncEvent>;
  notes: string;
  evidenceNote: string;
  signOff: SignOffState;
  riskScore: RiskScore;
}
export interface ViewportState { scrollX: number; scrollY: number; }
export interface FocusTarget { itemId: string | null; control: string | null; }
export interface ReadingPosition { section: WorkflowStage; itemId: string | null; offset: number; }
export interface AccessibilityState { textSize: 'small' | 'medium' | 'large'; highContrast: boolean; reducedMotion: boolean; focusTarget: FocusTarget; readingPosition: ReadingPosition; }
export interface WorkspaceState {
  route: string;
  stage: WorkflowStage;
  selection: string[];
  viewport: ViewportState;
  activeSection: string | null;
  openDialog: string | null;
  signOff: SignOffState;
  accessibility: AccessibilityState;
  updatedAt: HlcTimestamp;
}
export interface MaterializedState { document: InspectionReport; workspaceByDevice: Record<string, WorkspaceState>; activeDeviceId: string | null; conflicts: ConflictRecord[]; }
export interface ConflictRecord { id: string; doc_id: string; path: string; winner_event: SyncEvent; loser_event: SyncEvent; resolution_event?: SyncEvent; status: 'open' | 'resolved'; reason: 'lww' | 'delete-wins' | 'clock-warning'; }

export const initialDocument = (docId: string): InspectionReport => ({
  id: docId, title: '', stage: 'Site', site: { name: '', address: '', visitDate: '' }, checklist: {}, checklistTombstones: {}, notes: '',
  signOff: { inspectorName: '', declaration: '', confirmed: false }, evidenceNote: '', riskScore: { level: 'Low', color: 'green', failedCount: 0, applicableCount: 0 },
});
export const initialWorkspace = (): WorkspaceState => ({
  route: '/reports', stage: 'Site', selection: [], viewport: { scrollX: 0, scrollY: 0 }, activeSection: null, openDialog: null,
  signOff: { inspectorName: '', declaration: '', confirmed: false }, accessibility: { textSize: 'medium', highContrast: false, reducedMotion: false, focusTarget: { itemId: null, control: null }, readingPosition: { section: 'Site', itemId: null, offset: 0 } }, updatedAt: '0000000000000:000000:',
});

export const computeRiskScore = (checklist: Record<string, ChecklistItem>): RiskScore => {
  const items = Object.values(checklist).filter((item) => item.status !== 'na');
  const failedCount = items.filter((item) => item.status === 'fail').length;
  const ratio = items.length ? failedCount / items.length : 0;
  return { failedCount, applicableCount: items.length, level: ratio >= 0.5 ? 'High' : ratio > 0 ? 'Medium' : 'Low', color: ratio >= 0.5 ? 'red' : ratio > 0 ? 'amber' : 'green' };
};
