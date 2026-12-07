/**
 * Exact 3D OBB / Capsule-vs-OBB Framing Clash Engine (`@kruschdev/pascal-mep-kernel/framing`).
 * Ported from battle-tested `pascal-plugin-hvac/src/imc/framing-interop.ts` with trade-parameterized
 * clash/boreability policies for HVAC, Electrical, and Plumbing.
 */

import type { SceneNodeLike, TradeId, Vec3 } from '../types' // [VERIFY_LOCALLY: SceneNodeLike exported from ../types]
import type {
  FramingClashEvaluationContext,
  FramingClashFinding,
  FramingClashPolicy,
  FramingRunSpec,
  FramingSegmentObstacle,
} from './types'

export type Obb3D = {
  readonly center: Vec3
  readonly axes: readonly [Vec3, Vec3, Vec3]
  readonly halfExtents: readonly [number, number, number]
}

function finiteNum(val: unknown): number | undefined {
  if (typeof val === 'number') return Number.isFinite(val) ? val : undefined
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function normalize3(v: Vec3, fallback: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2])
  return len > 1e-8 ? [v[0] / len, v[1] / len, v[2] / len] : fallback
}

export function buildSegmentObb(
  start: Vec3,
  end: Vec3,
  widthM: number,
  heightM: number,
  upHint?: Vec3,
): Obb3D | null {
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  const dz = end[2] - start[2]
  const len = Math.hypot(dx, dy, dz)
  if (!(len >= 1e-5)) return null

  const u0: Vec3 = [dx / len, dy / len, dz / len]
  let refUp: Vec3 =
    upHint &&
    Number.isFinite(upHint[0]) &&
    Number.isFinite(upHint[1]) &&
    Number.isFinite(upHint[2]) &&
    Math.hypot(upHint[0], upHint[1], upHint[2]) > 1e-6
      ? normalize3(upHint, [0, 1, 0])
      : Math.abs(u0[1]) > 0.92
        ? [0, 0, 1]
        : [0, 1, 0]
  if (Math.abs(dot3(refUp, u0)) > 0.98) {
    refUp = Math.abs(u0[1]) > 0.92 ? [0, 0, 1] : [0, 1, 0]
  }
  const u1 = normalize3(cross3(refUp, u0), Math.abs(u0[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1])
  const u2 = normalize3(cross3(u0, u1), [0, 1, 0])

  const safeW = Number.isFinite(widthM) ? widthM : 0.002
  const safeH = Number.isFinite(heightM) ? heightM : 0.002

  return {
    center: [(start[0] + end[0]) * 0.5, (start[1] + end[1]) * 0.5, (start[2] + end[2]) * 0.5],
    axes: [u0, u1, u2],
    halfExtents: [len * 0.5, Math.max(0.001, safeW * 0.5), Math.max(0.001, safeH * 0.5)],
  }
}

export function obbOverlapDepthM(a: Obb3D, b: Obb3D): number {
  const diff: Vec3 = [
    b.center[0] - a.center[0],
    b.center[1] - a.center[1],
    b.center[2] - a.center[2],
  ]
  let minOverlap = Infinity

  const testAxis = (rawAxis: Vec3): boolean => {
    const len = Math.hypot(rawAxis[0], rawAxis[1], rawAxis[2])
    if (!(len >= 1e-6)) return true
    const axis: Vec3 = [rawAxis[0] / len, rawAxis[1] / len, rawAxis[2] / len]
    const ra =
      a.halfExtents[0] * Math.abs(dot3(a.axes[0], axis)) +
      a.halfExtents[1] * Math.abs(dot3(a.axes[1], axis)) +
      a.halfExtents[2] * Math.abs(dot3(a.axes[2], axis))
    const rb =
      b.halfExtents[0] * Math.abs(dot3(b.axes[0], axis)) +
      b.halfExtents[1] * Math.abs(dot3(b.axes[1], axis)) +
      b.halfExtents[2] * Math.abs(dot3(b.axes[2], axis))
    const dist = Math.abs(dot3(diff, axis))
    const overlap = ra + rb - dist
    if (overlap <= 0) return false
    if (overlap < minOverlap) minOverlap = overlap
    return true
  }

  for (let i = 0; i < 3; i++) {
    if (!testAxis(a.axes[i]!)) return 0
    if (!testAxis(b.axes[i]!)) return 0
  }
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (!testAxis(cross3(a.axes[i]!, b.axes[j]!))) return 0
    }
  }
  return Number.isFinite(minOverlap) ? minOverlap : 0
}

export function closestMidpointBetweenSegments(
  p1: Vec3,
  q1: Vec3,
  p2: Vec3,
  q2: Vec3,
): Vec3 {
  const d1: Vec3 = [q1[0] - p1[0], q1[1] - p1[1], q1[2] - p1[2]]
  const d2: Vec3 = [q2[0] - p2[0], q2[1] - p2[1], q2[2] - p2[2]]
  const r: Vec3 = [p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]]
  const a = dot3(d1, d1)
  const e = dot3(d2, d2)
  const f = dot3(d2, r)

  let s = 0
  let t = 0
  if (a <= 1e-10 && e <= 1e-10) {
    return [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5, (p1[2] + p2[2]) * 0.5]
  }
  if (a <= 1e-10) {
    t = Math.min(1, Math.max(0, f / e))
  } else {
    const c = dot3(d1, r)
    if (e <= 1e-10) {
      s = Math.min(1, Math.max(0, -c / a))
    } else {
      const b = dot3(d1, d2)
      const denom = a * e - b * b
      if (Math.abs(denom) > 1e-12) {
        s = Math.min(1, Math.max(0, (b * f - c * e) / denom))
      }
      t = (b * s + f) / e
      if (t < 0) {
        t = 0
        s = Math.min(1, Math.max(0, -c / a))
      } else if (t > 1) {
        t = 1
        s = Math.min(1, Math.max(0, (b - c) / a))
      }
    }
  }
  const c1: Vec3 = [p1[0] + d1[0] * s, p1[1] + d1[1] * s, p1[2] + d1[2] * s]
  const c2: Vec3 = [p2[0] + d2[0] * t, p2[1] + d2[1] * t, p2[2] + d2[2] * t]
  return [(c1[0] + c2[0]) * 0.5, (c1[1] + c2[1]) * 0.5, (c1[2] + c2[2]) * 0.5]
}

export function segmentToObbDistance(
  a: Vec3,
  b: Vec3,
  obb: Obb3D,
): { distM: number; interiorPenM: number; witnessWorld: Vec3 } {
  const toLocal = (p: Vec3): Vec3 => {
    const r: Vec3 = [p[0] - obb.center[0], p[1] - obb.center[1], p[2] - obb.center[2]]
    return [dot3(r, obb.axes[0]), dot3(r, obb.axes[1]), dot3(r, obb.axes[2])]
  }
  const toWorld = (l: Vec3): Vec3 => [
    obb.center[0] + obb.axes[0][0] * l[0] + obb.axes[1][0] * l[1] + obb.axes[2][0] * l[2],
    obb.center[1] + obb.axes[0][1] * l[0] + obb.axes[1][1] * l[1] + obb.axes[2][1] * l[2],
    obb.center[2] + obb.axes[0][2] * l[0] + obb.axes[1][2] * l[1] + obb.axes[2][2] * l[2],
  ]

  const aL = toLocal(a)
  const bL = toLocal(b)
  const dL: Vec3 = [bL[0] - aL[0], bL[1] - aL[1], bL[2] - aL[2]]
  const h = obb.halfExtents
  const ts = [0, 1]
  for (let k = 0; k < 3; k++) {
    const dv = dL[k]!
    const hk = h[k]!
    const ak = aL[k]!
    if (Math.abs(dv) > 1e-9) {
      for (const target of [-hk, 0, hk]) {
        const tHit = (target - ak) / dv
        if (tHit > 0 && tHit < 1) ts.push(tHit)
      }
    }
  }
  for (let i = 0; i < 3; i++) {
    for (let j = i + 1; j < 3; j++) {
      for (const si of [-1, 1]) {
        for (const sj of [-1, 1]) {
          const denom = si * dL[i]! - sj * dL[j]!
          if (Math.abs(denom) > 1e-9) {
            const num = h[i]! - h[j]! - (si * aL[i]! - sj * aL[j]!)
            const tEq = num / denom
            if (tEq > 0 && tEq < 1) ts.push(tEq)
          }
        }
      }
    }
  }
  ts.sort((x, y) => x - y)

  let minDistSq = Infinity
  let maxInteriorPen = 0
  let bestT = 0.5

  const evalCandidateT = (t: number) => {
    const p0 = aL[0] + dL[0] * t
    const p1 = aL[1] + dL[1] * t
    const p2 = aL[2] + dL[2] * t
    const c0 = Math.max(-h[0], Math.min(h[0], p0))
    const c1 = Math.max(-h[1], Math.min(h[1], p1))
    const c2 = Math.max(-h[2], Math.min(h[2], p2))
    const dSq = (p0 - c0) * (p0 - c0) + (p1 - c1) * (p1 - c1) + (p2 - c2) * (p2 - c2)
    if (dSq <= 1e-12) {
      const pen = Math.max(
        0,
        Math.min(h[0] - Math.abs(p0), h[1] - Math.abs(p1), h[2] - Math.abs(p2)),
      )
      if (minDistSq > 1e-12 || pen > maxInteriorPen) {
        minDistSq = 0
        maxInteriorPen = pen
        bestT = t
      }
    } else if (dSq < minDistSq) {
      minDistSq = dSq
      bestT = t
    }
  }

  for (let idx = 0; idx < ts.length; idx++) {
    evalCandidateT(ts[idx]!)
  }
  for (let idx = 0; idx < ts.length - 1; idx++) {
    const tA = ts[idx]!
    const tB = ts[idx + 1]!
    if (tB - tA <= 1e-9) continue
    const tMid = 0.5 * (tA + tB)
    evalCandidateT(tMid)
    let num = 0
    let den = 0
    for (let k = 0; k < 3; k++) {
      const pm = aL[k]! + dL[k]! * tMid
      const hk = h[k]!
      if (pm < -hk) {
        num -= (aL[k]! + hk) * dL[k]!
        den += dL[k]! * dL[k]!
      } else if (pm > hk) {
        num -= (aL[k]! - hk) * dL[k]!
        den += dL[k]! * dL[k]!
      }
    }
    if (den > 1e-12) {
      const tStar = Math.max(tA, Math.min(tB, num / den))
      evalCandidateT(tStar)
    }
  }

  const pBest: Vec3 = [aL[0] + dL[0] * bestT, aL[1] + dL[1] * bestT, aL[2] + dL[2] * bestT]
  const cBest: Vec3 = [
    Math.max(-h[0], Math.min(h[0], pBest[0])),
    Math.max(-h[1], Math.min(h[1], pBest[1])),
    Math.max(-h[2], Math.min(h[2], pBest[2])),
  ]
  const wSeg = toWorld(pBest)
  const wBox = toWorld(cBest)
  return {
    distM: Math.sqrt(Math.max(0, minDistSq)),
    interiorPenM: maxInteriorPen,
    witnessWorld: [(wSeg[0] + wBox[0]) * 0.5, (wSeg[1] + wBox[1]) * 0.5, (wSeg[2] + wBox[2]) * 0.5],
  }
}

export function resolveFramingMemberKind(obs: FramingSegmentObstacle): string {
  const raw =
    obs.role ??
    (obs.kind && obs.kind !== 'segment' && obs.kind !== 'box' ? obs.kind : 'framing-member')
  return raw.trim().toLowerCase()
}

export function buildSceneLevelElevationMap(
  sceneNodes: Readonly<Record<string, SceneNodeLike>>,
): Map<string, number> {
  const levelWorldY = new Map<string, number>()
  const allNodes = Object.values(sceneNodes)
  const insertionIdx = new Map<string, number>()
  allNodes.forEach((n, i) => {
    if (n && typeof n.id === 'string') insertionIdx.set(n.id, i)
  })
  const explicitLevelNum = (lvl: SceneNodeLike): number =>
    finiteNum((lvl as Record<string, unknown>).level) ?? Infinity

  for (const b of allNodes) {
    if (!b || b.type !== 'building') continue
    const bRec = b as Record<string, unknown>
    const pos = Array.isArray(bRec.position) ? bRec.position : null
    const baseY = pos ? (finiteNum(pos[1]) ?? 0) : 0
    const seen = new Set<string>()
    const siblings: SceneNodeLike[] = []
    const childIds = Array.isArray(bRec.children) ? (bRec.children as string[]) : []
    for (const cid of childIds) {
      const c = Object.hasOwn(sceneNodes, cid) ? sceneNodes[cid] : undefined
      if (c && c.type === 'level' && !seen.has(c.id)) {
        seen.add(c.id)
        siblings.push(c)
      }
    }
    for (const n of allNodes) {
      if (n && n.type === 'level' && n.parentId === b.id && !seen.has(n.id)) {
        seen.add(n.id)
        siblings.push(n)
      }
    }
    siblings.sort((a, c) => {
      const la = explicitLevelNum(a)
      const lc = explicitLevelNum(c)
      if (la !== lc) return la - lc
      return (insertionIdx.get(a.id) ?? 0) - (insertionIdx.get(c.id) ?? 0)
    })
    let y = baseY
    for (const lvl of siblings) {
      const lRec = lvl as Record<string, unknown>
      const resolvedElev = finiteNum(lRec.elevation) ?? finiteNum(lRec.elevationM) ?? y
      levelWorldY.set(lvl.id, resolvedElev)
      y = resolvedElev + (finiteNum(lRec.height) ?? 2.7432)
    }
  }
  for (const n of allNodes) {
    if (!n || n.type !== 'level' || levelWorldY.has(n.id)) continue
    const nRec = n as Record<string, unknown>
    const explicit = finiteNum(nRec.elevation) ?? finiteNum(nRec.elevationM)
    if (explicit !== undefined) {
      levelWorldY.set(n.id, explicit)
    } else {
      levelWorldY.set(n.id, (finiteNum(nRec.level) ?? 0) * (finiteNum(nRec.height) ?? 2.7432))
    }
  }
  return levelWorldY
}

function resolveRunLevelInfo(
  run: FramingRunSpec,
  sceneNodes?: Readonly<Record<string, SceneNodeLike>> | null,
  levelElevMap?: ReadonlyMap<string, number>,
): { levelId: string | null; elevationY: number } {
  if (typeof run.baseElevationY === 'number' && Number.isFinite(run.baseElevationY)) {
    return { levelId: run.levelId ?? null, elevationY: run.baseElevationY }
  }
  const directLevelId = typeof run.levelId === 'string' ? run.levelId : null
  if (!sceneNodes) {
    return { levelId: directLevelId, elevationY: 0 }
  }
  const nodeKey = run.nodeId ?? run.id
  let cur: SceneNodeLike | undefined = Object.hasOwn(sceneNodes, nodeKey) ? sceneNodes[nodeKey] : undefined
  let hops = 0
  while (cur && hops++ < 8) {
    if (cur.type === 'level') {
      const elevationY =
        levelElevMap?.get(cur.id) ??
        finiteNum((cur as Record<string, unknown>).elevation) ??
        finiteNum((cur as Record<string, unknown>).elevationM) ??
        (finiteNum((cur as Record<string, unknown>).level) ?? 0) *
          (finiteNum((cur as Record<string, unknown>).height) ?? 2.7432)
      return { levelId: cur.id, elevationY }
    }
    const pid: string | null =
      typeof cur.parentId === 'string'
        ? cur.parentId
        : typeof (cur as Record<string, unknown>).levelId === 'string'
          ? ((cur as Record<string, unknown>).levelId as string)
          : null
    cur = pid && Object.hasOwn(sceneNodes, pid) ? sceneNodes[pid] : undefined
  }
  return {
    levelId: directLevelId,
    elevationY: directLevelId ? (levelElevMap?.get(directLevelId) ?? 0) : 0,
  }
}

const PRIMARY_UNCUTTABLE_FRAMING_KINDS: ReadonlySet<string> = new Set([
  'truss',
  'truss-chord',
  'truss-web',
  'beam',
  'lvl',
  'glulam',
  'ridge-beam',
  'purlin',
  'girder',
  'header',
  'king-stud',
  'jack-stud',
  'post',
  'column',
  'rafter',
  'hip-rafter',
  'valley-rafter',
  'collar-tie',
])

const STANDARD_BOREABLE_FRAMING_KINDS: ReadonlySet<string> = new Set([
  'stud',
  'wall-stud',
  'cripple',
  'cripple-stud',
  'top-plate',
  'bottom-plate',
  'sill-plate',
  'ceiling-joist',
  'floor-joist',
])

function isKindInSet(kind: string, set: ReadonlySet<string> | undefined): boolean {
  if (!set || set.size === 0) return false
  if (set.has(kind)) return true
  for (const item of set) {
    if (kind === item || kind.endsWith(`-${item}`) || kind.startsWith(`${item}-`)) {
      return true
    }
  }
  return false
}

function defaultHvacCodeRef(kind: string): string {
  if (kind.includes('rafter') || kind.includes('truss')) return 'IRC R802.7 / IMC 603.1'
  if (kind.includes('joist')) return 'IRC R502.8 / IMC 603.1'
  return 'IRC R602.6 / IMC 603.1'
}

export const HVAC_FRAMING_CLASH_POLICY: FramingClashPolicy = {
  trade: 'hvac',
  toleranceM: 0.008,
  // HVAC ducts cannot field-bore structural framing members
  resolveCodeRef: (kind) => defaultHvacCodeRef(kind),
}

export const ELECTRICAL_FRAMING_CLASH_POLICY: FramingClashPolicy = {
  trade: 'electrical',
  toleranceM: 0.008,
  uncuttableKinds: PRIMARY_UNCUTTABLE_FRAMING_KINDS,
  boreableKinds: STANDARD_BOREABLE_FRAMING_KINDS,
  isBoreableMember: (ctx) => {
    const w = Number.isFinite(ctx.run.outerWidthM) ? Math.max(0.002, ctx.run.outerWidthM) : 0.02
    const h = Number.isFinite(ctx.run.outerHeightM) ? Math.max(0.002, ctx.run.outerHeightM) : w
    const maxOdM = Math.max(w, h)
    if (maxOdM > 0.055) return false
    // Must cross member substantially perpendicular (within ~35 deg of normal -> cos <= 0.57)
    if (ctx.axisAlignmentCos > 0.57) return false
    // IRC R602.6 / R502.8 sanity check against member depth (<= 40% for studs/plates, <= 33% for joists)
    const isJoist = ctx.memberKind.includes('joist')
    const maxRatio = isJoist ? 0.333 : 0.4
    return ctx.memberDepthM <= 0 || maxOdM <= ctx.memberDepthM * maxRatio + 1e-4
  },
  resolveCodeRef: (kind) =>
    kind.includes('rafter') || kind.includes('truss')
      ? 'IRC R802.7 / NEC 300.4'
      : kind.includes('joist')
        ? 'IRC R502.8 / NEC 300.4'
        : 'IRC R602.6 / NEC 300.4',
}

export const PLUMBING_FRAMING_CLASH_POLICY: FramingClashPolicy = {
  trade: 'plumbing',
  toleranceM: 0.008,
  uncuttableKinds: PRIMARY_UNCUTTABLE_FRAMING_KINDS,
  boreableKinds: STANDARD_BOREABLE_FRAMING_KINDS,
  isBoreableMember: (ctx) => {
    const w = Number.isFinite(ctx.run.outerWidthM) ? Math.max(0.002, ctx.run.outerWidthM) : 0.02
    const h = Number.isFinite(ctx.run.outerHeightM) ? Math.max(0.002, ctx.run.outerHeightM) : w
    const maxOdM = Math.max(w, h)
    if (ctx.axisAlignmentCos > 0.57) return false
    const isJoist = ctx.memberKind.includes('joist')
    // IRC R502.8 (joist bore <= D/3) and IRC R602.6 (stud/plate bore <= 40% non-bearing/60% doubled; conservative 40%)
    const maxRatio = isJoist ? 1 / 3 : 0.4
    return ctx.memberDepthM > 0 ? maxOdM <= ctx.memberDepthM * maxRatio + 1e-4 : maxOdM <= 0.045
  },
  resolveCodeRef: () => 'IRC R502.8 / R602.6 / R802',
}

type PreparedFramingObstacle = {
  readonly obs: FramingSegmentObstacle
  readonly segStart: Vec3
  readonly segEnd: Vec3
  readonly majorAxis: Vec3
  readonly memberWidthM: number
  readonly memberDepthM: number
  readonly resolvedKind: string
  readonly resolvedLabel: string
  readonly obb: Obb3D
  readonly minX: number
  readonly maxX: number
  readonly minY: number
  readonly maxY: number
  readonly minZ: number
  readonly maxZ: number
}

function prepareFramingObstacles(
  framingObstacles: ReadonlyArray<FramingSegmentObstacle>,
): PreparedFramingObstacle[] {
  const prepared: PreparedFramingObstacle[] = []

  for (const obs of framingObstacles) {
    if (!obs) continue
    const resolvedKind = resolveFramingMemberKind(obs)
    const rawDisplayKind =
      obs.role ?? (obs.kind && obs.kind !== 'segment' && obs.kind !== 'box' ? obs.kind : 'framing-member')
    const resolvedLabel =
      obs.label ?? (obs.nominalSize ? `${obs.nominalSize} ${rawDisplayKind}` : obs.id)

    if (Array.isArray(obs.start) && Array.isArray(obs.end) && obs.start.length >= 3 && obs.end.length >= 3) {
      const sx0 = finiteNum(obs.start[0])
      const sy0 = finiteNum(obs.start[1])
      const sz0 = finiteNum(obs.start[2])
      const ex0 = finiteNum(obs.end[0])
      const ey0 = finiteNum(obs.end[1])
      const ez0 = finiteNum(obs.end[2])
      if (
        sx0 === undefined ||
        sy0 === undefined ||
        sz0 === undefined ||
        ex0 === undefined ||
        ey0 === undefined ||
        ez0 === undefined
      ) {
        continue
      }
      const startPt: Vec3 = [sx0, sy0, sz0]
      const endPt: Vec3 = [ex0, ey0, ez0]
      const wM = Math.max(0.002, finiteNum(obs.widthM) ?? 0.038)
      const hM = Math.max(0.002, finiteNum(obs.heightM ?? obs.depthM) ?? 0.14)
      const obb = buildSegmentObb(startPt, endPt, wM, hM, obs.upAxis ?? obs.upHint)
      if (!obb) continue
      const r = Math.hypot(obb.halfExtents[1], obb.halfExtents[2])
      prepared.push({
        obs,
        segStart: startPt,
        segEnd: endPt,
        majorAxis: obb.axes[0],
        memberWidthM: Math.min(wM, hM),
        memberDepthM: Math.max(wM, hM),
        resolvedKind,
        resolvedLabel,
        obb,
        minX: Math.min(startPt[0], endPt[0]) - r,
        maxX: Math.max(startPt[0], endPt[0]) + r,
        minY: Math.min(startPt[1], endPt[1]) - r,
        maxY: Math.max(startPt[1], endPt[1]) + r,
        minZ: Math.min(startPt[2], endPt[2]) - r,
        maxZ: Math.max(startPt[2], endPt[2]) + r,
      })
    } else if (
      Array.isArray(obs.center) &&
      Array.isArray(obs.size) &&
      obs.center.length >= 3 &&
      obs.size.length >= 3
    ) {
      const cx0 = finiteNum(obs.center[0])
      const cy0 = finiteNum(obs.center[1])
      const cz0 = finiteNum(obs.center[2])
      if (cx0 === undefined || cy0 === undefined || cz0 === undefined) continue
      const centerPt: Vec3 = [cx0, cy0, cz0]
      const sx = Math.max(0.01, finiteNum(obs.size[0]) ?? 0.038)
      const sy = Math.max(0.01, finiteNum(obs.size[1]) ?? 0.038)
      const sz = Math.max(0.01, finiteNum(obs.size[2]) ?? 0.038)
      const ang = finiteNum(obs.rotY) ?? 0
      const c = Math.cos(ang)
      const s = Math.sin(ang)
      const ax0: Vec3 = [c, 0, -s]
      const ax1: Vec3 = [0, 1, 0]
      const ax2: Vec3 = [s, 0, c]
      const obb: Obb3D = {
        center: centerPt,
        axes: [ax0, ax1, ax2],
        halfExtents: [sx * 0.5, sy * 0.5, sz * 0.5],
      }
      const r = Math.hypot(sx * 0.5, sy * 0.5, sz * 0.5)
      // Explicitly handle Y-major, Z-major, and X-major rotated boxes
      const [majorAxis, majorHalf, crossA, crossB]: [Vec3, number, number, number] =
        sy >= sx && sy >= sz
          ? [ax1, sy * 0.5, sx, sz]
          : sz > sx
            ? [ax2, sz * 0.5, sx, sy]
            : [ax0, sx * 0.5, sy, sz]
      const segStart: Vec3 = [
        centerPt[0] - majorAxis[0] * majorHalf,
        centerPt[1] - majorAxis[1] * majorHalf,
        centerPt[2] - majorAxis[2] * majorHalf,
      ]
      const segEnd: Vec3 = [
        centerPt[0] + majorAxis[0] * majorHalf,
        centerPt[1] + majorAxis[1] * majorHalf,
        centerPt[2] + majorAxis[2] * majorHalf,
      ]
      prepared.push({
        obs,
        segStart,
        segEnd,
        majorAxis,
        memberWidthM: Math.min(crossA, crossB),
        memberDepthM: Math.max(crossA, crossB),
        resolvedKind,
        resolvedLabel,
        obb,
        minX: centerPt[0] - r,
        maxX: centerPt[0] + r,
        minY: centerPt[1] - r,
        maxY: centerPt[1] + r,
        minZ: centerPt[2] - r,
        maxZ: centerPt[2] + r,
      })
    }
  }

  return prepared
}

function tradeNoun(trade: TradeId): string {
  if (trade === 'hvac') return 'Duct'
  if (trade === 'plumbing') return 'Pipe'
  return 'Raceway/Cable'
}

/**
 * Compute exact 3D OBB / capsule-vs-OBB clashes between MEP `FramingRunSpec[]`
 * and `FramingSegmentObstacle[]`, applying trade-specific boreability and code references.
 */
export function auditRunFramingClashes(
  runs: ReadonlyArray<FramingRunSpec>,
  framingObstacles: ReadonlyArray<FramingSegmentObstacle>,
  policy: FramingClashPolicy = HVAC_FRAMING_CLASH_POLICY,
  sceneNodes?: Readonly<Record<string, SceneNodeLike>> | null,
): FramingClashFinding[] {
  if (runs.length === 0 || framingObstacles.length === 0) return []

  const preparedObstacles = prepareFramingObstacles(framingObstacles)
  if (preparedObstacles.length === 0) return []

  const toleranceM =
    typeof policy.toleranceM === 'number' && Number.isFinite(policy.toleranceM)
      ? Math.max(0, policy.toleranceM)
      : 0.008
  const levelElevMap = sceneNodes ? buildSceneLevelElevationMap(sceneNodes) : undefined
  const findings: FramingClashFinding[] = []
  let seq = 1

  for (const run of runs) {
    if (!run || !Array.isArray(run.path) || run.path.length < 2) continue
    const { levelId: runLevel, elevationY: baseY } = resolveRunLevelInfo(run, sceneNodes, levelElevMap)

    const worldPath: Vec3[] = []
    for (const pt of run.path) {
      if (
        Array.isArray(pt) &&
        pt.length >= 3 &&
        Number.isFinite(pt[0]) &&
        Number.isFinite(pt[1]) &&
        Number.isFinite(pt[2])
      ) {
        worldPath.push([pt[0], pt[1] + baseY, pt[2]])
      }
    }
    if (worldPath.length < 2) continue

    const widthM = Math.max(0.002, Number.isFinite(run.outerWidthM) ? run.outerWidthM : 0.02)
    const heightM = Math.max(0.002, Number.isFinite(run.outerHeightM) ? run.outerHeightM : widthM)
    const isRound = run.isRound === true
    const runHalfR = Math.hypot(widthM * 0.5, heightM * 0.5)
    const effectiveTrade: TradeId = run.trade ?? policy.trade

    const findAdjacentHorizHint = (segIdx: number): Vec3 | undefined => {
      for (let step = 1; step < worldPath.length; step++) {
        for (const cand of [segIdx - step, segIdx + step]) {
          if (cand < 1 || cand >= worldPath.length) continue
          const pa = worldPath[cand - 1]!
          const pb = worldPath[cand]!
          const dh = Math.hypot(pb[0] - pa[0], pb[2] - pa[2])
          if (dh >= 1e-3) return [(pb[0] - pa[0]) / dh, 0, (pb[2] - pa[2]) / dh]
        }
      }
      return undefined
    }

    for (let i = 1; i < worldPath.length; i++) {
      const a = worldPath[i - 1]!
      const b = worldPath[i]!
      const segLen = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
      const isNearVertical = segLen >= 1e-5 && Math.abs(b[1] - a[1]) / segLen > 0.92
      const upHint = !isRound && isNearVertical ? findAdjacentHorizHint(i) : undefined
      const segObb = buildSegmentObb(a, b, widthM, heightM, upHint)
      if (!segObb) continue

      const sMinX = Math.min(a[0], b[0]) - runHalfR
      const sMaxX = Math.max(a[0], b[0]) + runHalfR
      const sMinY = Math.min(a[1], b[1]) - runHalfR
      const sMaxY = Math.max(a[1], b[1]) + runHalfR
      const sMinZ = Math.min(a[2], b[2]) - runHalfR
      const sMaxZ = Math.max(a[2], b[2]) + runHalfR

      for (const item of preparedObstacles) {
        if (
          sMaxX < item.minX ||
          sMinX > item.maxX ||
          sMaxY < item.minY ||
          sMinY > item.maxY ||
          sMaxZ < item.minZ ||
          sMinZ > item.maxZ
        ) {
          continue
        }

        let overlapM = obbOverlapDepthM(segObb, item.obb)
        let customWitness: Vec3 | null = null
        if (isRound && overlapM > 0) {
          const exact = segmentToObbDistance(a, b, item.obb)
          customWitness = exact.witnessWorld
          const radiusM = Math.max(widthM, heightM) * 0.5
          const radialOverlap =
            exact.distM <= 1e-9
              ? radiusM + exact.interiorPenM
              : radiusM - exact.distM
          overlapM = radialOverlap > 0 ? Math.min(overlapM, radialOverlap) : 0
        }

        if (overlapM <= toleranceM) continue

        const axisAlignmentCos = Math.min(1, Math.abs(dot3(segObb.axes[0], item.majorAxis)))
        const evalCtx: FramingClashEvaluationContext = {
          run,
          segmentIndex: i - 1,
          segStart: a,
          segEnd: b,
          obstacle: item.obs,
          memberKind: item.resolvedKind,
          memberLabel: item.resolvedLabel,
          memberStart: item.segStart,
          memberEnd: item.segEnd,
          memberWidthM: item.memberWidthM,
          memberDepthM: item.memberDepthM,
          axisAlignmentCos,
          overlapM,
        }

        const isUncuttable = isKindInSet(item.resolvedKind, policy.uncuttableKinds)
        if (!isUncuttable) {
          const isBoreCandidate =
            policy.boreableKinds !== undefined
              ? isKindInSet(item.resolvedKind, policy.boreableKinds)
              : false
          if (isBoreCandidate && (!policy.isBoreableMember || policy.isBoreableMember(evalCtx))) {
            continue
          }
        }

        const clashPos =
          customWitness ?? closestMidpointBetweenSegments(a, b, item.segStart, item.segEnd)
        const overlapMm = Math.round(overlapM * 1000)
        const codeRef = policy.resolveCodeRef
          ? policy.resolveCodeRef(item.resolvedKind, evalCtx)
          : defaultHvacCodeRef(item.resolvedKind)
        const noun = tradeNoun(effectiveTrade)

        findings.push({
          id: `${run.id}_fclash_${seq++}`,
          trade: effectiveTrade,
          runId: run.id,
          segmentIndex: i - 1,
          framingMemberId: item.obs.id,
          framingMemberKind: item.resolvedKind,
          framingMemberLabel: item.resolvedLabel,
          position: clashPos,
          overlapM,
          runHalfWidthM: widthM * 0.5,
          runHalfHeightM: heightM * 0.5,
          codeRef,
          detail: `${noun} ${run.name ?? run.id} segment #${i} clashes with ${item.resolvedKind} (${item.resolvedLabel}) by ${overlapMm} mm.`,
        })
      }
    }
  }

  return findings
}
