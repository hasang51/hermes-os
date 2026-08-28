import { nanoid } from "nanoid";
import { getDb } from "./db";
import type { ApprovalPolicy, ArtifactRef, BridgeEvent, ProposedAction } from "./contract";
import type { ApprovalState, MissionState, MissionStatus } from "./machine";

export interface MissionRow {
  id: string;
  title: string;
  goal: string;
  successMetric: string;
  maxBudgetUsd: number;
  approvalPolicy: ApprovalPolicy;
  status: MissionStatus;
  costUsd: number;
  attempt: number;
  blockedOn: string | null;
  pauseReason: string | null;
  failure: string | null;
  retryable: boolean;
  summary: string | null;
  result: string | null;
  metricAchieved: boolean;
  bridgeCursor: number;
  runtimeLabel: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredEvent {
  id: number;
  seq: number;
  kind: string;
  ts: string;
  payload: BridgeEvent;
}

const now = () => new Date().toISOString();

/* eslint-disable @typescript-eslint/no-explicit-any */
function toMission(r: any): MissionRow {
  return {
    id: r.id,
    title: r.title,
    goal: r.goal,
    successMetric: r.success_metric,
    maxBudgetUsd: r.max_budget_usd,
    approvalPolicy: r.approval_policy,
    status: r.status,
    costUsd: r.cost_usd,
    attempt: r.attempt,
    blockedOn: r.blocked_on,
    pauseReason: r.pause_reason,
    failure: r.failure,
    retryable: !!r.retryable,
    summary: r.summary,
    result: r.result,
    metricAchieved: !!r.metric_achieved,
    bridgeCursor: r.bridge_cursor,
    runtimeLabel: r.runtime_label,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function createMission(input: {
  title: string;
  goal: string;
  successMetric: string;
  maxBudgetUsd: number;
  approvalPolicy: ApprovalPolicy;
}): MissionRow {
  const id = `m_${nanoid(12)}`;
  const t = now();
  getDb()
    .prepare(
      `INSERT INTO missions (id,title,goal,success_metric,max_budget_usd,approval_policy,status,created_at,updated_at)
       VALUES (@id,@title,@goal,@sm,@budget,@policy,'draft',@t,@t)`,
    )
    .run({ id, title: input.title, goal: input.goal, sm: input.successMetric, budget: input.maxBudgetUsd, policy: input.approvalPolicy, t });
  return getMission(id)!;
}

export function getMission(id: string): MissionRow | null {
  const r = getDb().prepare(`SELECT * FROM missions WHERE id = ?`).get(id);
  return r ? toMission(r) : null;
}

export function listMissions(): MissionRow[] {
  return getDb().prepare(`SELECT * FROM missions ORDER BY created_at DESC`).all().map(toMission);
}

export function listActiveMissionIds(): string[] {
  return getDb()
    .prepare(`SELECT id FROM missions WHERE status IN ('launching','running','awaiting_approval','paused')`)
    .all()
    .map((r: any) => r.id as string);
}

/* --------------------------------------------------- state <-> persistence */

export function loadState(id: string): { mission: MissionRow; state: MissionState } | null {
  const mission = getMission(id);
  if (!mission) return null;
  const approvals = listApprovals(id);
  const eventCount = countEvents(id);
  const artifactCount = countArtifacts(id);
  const state: MissionState = {
    status: mission.status,
    policy: mission.approvalPolicy,
    budgetUsd: mission.maxBudgetUsd,
    costUsd: mission.costUsd,
    approvals,
    blockedOn: mission.blockedOn,
    attempt: mission.attempt,
    pauseReason: mission.pauseReason,
    failure: mission.failure,
    retryable: mission.retryable,
    completedAt: mission.completedAt,
    startedAt: mission.startedAt,
    result: mission.result,
    summary: mission.summary,
    metricAchieved: mission.metricAchieved,
    artifactCount,
    eventCount,
  };
  return { mission, state };
}

export function saveState(id: string, state: MissionState) {
  getDb()
    .prepare(
      `UPDATE missions SET status=@status, cost_usd=@cost, attempt=@attempt, blocked_on=@blocked,
        pause_reason=@pause, failure=@failure, retryable=@retryable, summary=@summary, result=@result,
        metric_achieved=@metric, started_at=@started, completed_at=@completed, updated_at=@t
       WHERE id=@id`,
    )
    .run({
      id,
      status: state.status,
      cost: state.costUsd,
      attempt: state.attempt,
      blocked: state.blockedOn,
      pause: state.pauseReason,
      failure: state.failure,
      retryable: state.retryable ? 1 : 0,
      summary: state.summary,
      result: state.result,
      metric: state.metricAchieved ? 1 : 0,
      started: state.startedAt,
      completed: state.completedAt,
      t: now(),
    });
  upsertApprovals(id, state.approvals);
}

export function setCursor(id: string, cursor: number) {
  getDb().prepare(`UPDATE missions SET bridge_cursor=?, updated_at=? WHERE id=?`).run(cursor, now(), id);
}

export function setRuntimeLabel(id: string, label: string) {
  getDb().prepare(`UPDATE missions SET runtime_label=?, updated_at=? WHERE id=?`).run(label, now(), id);
}

/** Clears the event/approval/artifact history for a retry, keeping the mission. */
export function resetRunHistory(id: string) {
  const d = getDb();
  d.prepare(`DELETE FROM events WHERE mission_id=?`).run(id);
  d.prepare(`DELETE FROM approvals WHERE mission_id=?`).run(id);
  d.prepare(`DELETE FROM artifacts WHERE mission_id=?`).run(id);
  d.prepare(`UPDATE missions SET bridge_cursor=0 WHERE id=?`).run(id);
}

/* ------------------------------------------------------------------ events */

/** Returns true if the event was new (idempotent on (mission, seq)). */
export function appendEvent(missionId: string, ev: BridgeEvent): boolean {
  const info = getDb()
    .prepare(
      `INSERT OR IGNORE INTO events (mission_id,seq,kind,payload,ts) VALUES (?,?,?,?,?)`,
    )
    .run(missionId, ev.seq, ev.kind, JSON.stringify(ev), ev.ts);
  return info.changes > 0;
}

export function listEvents(missionId: string, afterId = 0, limit = 500): StoredEvent[] {
  return getDb()
    .prepare(`SELECT * FROM events WHERE mission_id=? AND id>? ORDER BY id ASC LIMIT ?`)
    .all(missionId, afterId, limit)
    .map((r: any) => ({ id: r.id, seq: r.seq, kind: r.kind, ts: r.ts, payload: JSON.parse(r.payload) }));
}

export function countEvents(missionId: string): number {
  return (getDb().prepare(`SELECT COUNT(*) c FROM events WHERE mission_id=?`).get(missionId) as any).c;
}

/* --------------------------------------------------------------- approvals */

export function listApprovals(missionId: string): ApprovalState[] {
  return getDb()
    .prepare(`SELECT * FROM approvals WHERE mission_id=? ORDER BY created_at ASC`)
    .all(missionId)
    .map((r: any) => ({
      requestId: r.request_id,
      action: JSON.parse(r.action) as ProposedAction,
      status: r.status,
      auto: !!r.auto,
      decidedBy: r.decided_by ?? undefined,
      reason: r.reason ?? undefined,
    }));
}

function upsertApprovals(missionId: string, approvals: ApprovalState[]) {
  const stmt = getDb().prepare(
    `INSERT INTO approvals (request_id,mission_id,action,status,auto,decided_by,reason,created_at,decided_at)
     VALUES (@rid,@mid,@action,@status,@auto,@by,@reason,@t,@decidedAt)
     ON CONFLICT(mission_id,request_id) DO UPDATE SET
       status=excluded.status, auto=excluded.auto, decided_by=excluded.decided_by,
       reason=excluded.reason, decided_at=COALESCE(approvals.decided_at, excluded.decided_at)`,
  );
  const t = now();
  for (const a of approvals) {
    stmt.run({
      rid: a.requestId,
      mid: missionId,
      action: JSON.stringify(a.action),
      status: a.status,
      auto: a.auto ? 1 : 0,
      by: a.decidedBy ?? null,
      reason: a.reason ?? null,
      t,
      decidedAt: a.status === "pending" ? null : t,
    });
  }
}

export function countPendingApprovals(): number {
  return (getDb().prepare(`SELECT COUNT(*) c FROM approvals WHERE status='pending'`).get() as any).c;
}

export function listPendingApprovals(): Array<{ missionId: string; missionTitle: string; approval: ApprovalState; createdAt: string }> {
  return getDb()
    .prepare(
      `SELECT a.*, m.title AS mission_title FROM approvals a
       JOIN missions m ON m.id = a.mission_id
       WHERE a.status='pending' ORDER BY a.created_at ASC`,
    )
    .all()
    .map((r: any) => ({
      missionId: r.mission_id,
      missionTitle: r.mission_title,
      createdAt: r.created_at,
      approval: {
        requestId: r.request_id,
        action: JSON.parse(r.action),
        status: r.status,
        auto: !!r.auto,
        decidedBy: r.decided_by ?? undefined,
        reason: r.reason ?? undefined,
      },
    }));
}

/* --------------------------------------------------------------- artifacts */

export function saveArtifact(missionId: string, a: ArtifactRef) {
  getDb()
    .prepare(
      `INSERT INTO artifacts (id,mission_id,name,mime,content,url,bytes,sha256,created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .run(`a_${nanoid(10)}`, missionId, a.name, a.mime, a.content ?? null, a.url ?? null, a.bytes, a.sha256 ?? null, now());
}

export function listArtifacts(missionId: string) {
  return getDb()
    .prepare(`SELECT * FROM artifacts WHERE mission_id=? ORDER BY created_at ASC`)
    .all(missionId)
    .map((r: any) => ({
      id: r.id,
      name: r.name,
      mime: r.mime,
      content: r.content as string | null,
      url: r.url as string | null,
      bytes: r.bytes as number,
      sha256: r.sha256 as string | null,
      createdAt: r.created_at as string,
    }));
}

export function countArtifacts(missionId: string): number {
  return (getDb().prepare(`SELECT COUNT(*) c FROM artifacts WHERE mission_id=?`).get(missionId) as any).c;
}
