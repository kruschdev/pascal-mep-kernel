import { describe, expect, test } from 'bun:test'
import {
  type CanonicalRoofSegment,
  type RoofSegmentKind,
  compileLevelRoofShell,
  evaluateRoofSegmentSurfaceY,
  extractCanonicalRoofSegments,
  shouldAdoptRoofSegmentOntoLevel,
  shouldAdoptWallLessRoofLevel,
} from '../anatomy/roof'
import type { SceneNodeLike, Vec3 } from '../types'

function makeWall(
  id: string,
  parentId: string | null,
  start: readonly [number, number],
  end: readonly [number, number],
  height = 2.7,
): SceneNodeLike {
  return { id, type: 'wall', parentId, start, end, height }
}

function makeBoxWalls(
  prefix: string,
  levelId: string | null,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  height = 2.7,
): Record<string, SceneNodeLike> {
  return {
    [`${prefix}-n`]: makeWall(`${prefix}-n`, levelId, [minX, minZ], [maxX, minZ], height),
    [`${prefix}-s`]: makeWall(`${prefix}-s`, levelId, [minX, maxZ], [maxX, maxZ], height),
    [`${prefix}-w`]: makeWall(`${prefix}-w`, levelId, [minX, minZ], [minX, maxZ], height),
    [`${prefix}-e`]: makeWall(`${prefix}-e`, levelId, [maxX, minZ], [maxX, maxZ], height),
  }
}

describe('anatomy/roof — 7-type canonical roof shell & surface evaluation', () => {
  const WALL_H = 2.7
  const PITCH_6_12_DEG = (Math.atan(0.5) * 180) / Math.PI // ~26.56505 deg -> tan = 0.5 exact

  test('evaluates all 7 roof types accurately at ridge, mid-slope, eave, overhang, and outside', () => {
    const types: RoofSegmentKind[] = ['flat', 'shed', 'gable', 'hip', 'dutch', 'mansard', 'conical']

    for (const roofType of types) {
      const nodes: Record<string, SceneNodeLike> = {
        lvl1: { id: 'lvl1', type: 'level', level: 0 },
        seg1: {
          id: 'seg1',
          type: 'roof-segment',
          parentId: 'lvl1',
          roofType,
          position: [0, 0, 0],
          width: 10,
          depth: 8,
          pitch: roofType === 'flat' ? 0 : PITCH_6_12_DEG,
          overhang: 0.4,
        },
      }
      const segs = extractCanonicalRoofSegments(nodes, 'lvl1', WALL_H)
      expect(segs).toHaveLength(1)
      const seg = segs[0]!
      expect(seg.roofType).toBe(roofType)
      expect(seg.eaveY).toBeCloseTo(WALL_H, 6)

      if (roofType === 'flat') {
        expect(seg.pitchDeg).toBe(0)
        expect(seg.pitchRad).toBe(0)
        expect(seg.peakY).toBeCloseTo(WALL_H, 6)
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 0)).toBeCloseTo(WALL_H, 6)
        expect(evaluateRoofSegmentSurfaceY(seg, 4.9, 3.9)).toBeCloseTo(WALL_H, 6)
        expect(evaluateRoofSegmentSurfaceY(seg, 6.0, 0)).toBeNull()
      } else if (roofType === 'shed') {
        // High at lz = -4 (rise = 8 * 0.5 = 4.0), low at lz = +4 (eaveY = 2.7), center lz = 0 => 4.7
        expect(seg.peakY).toBeCloseTo(WALL_H + 4.0, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 0, -4)).toBeCloseTo(WALL_H + 4.0, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 0)).toBeCloseTo(WALL_H + 2.0, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 4)).toBeCloseTo(WALL_H, 5)
        // Downhill overhang lz = +4.3 -> unclamped drops below eave, clamped stays at eave
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 4.3, { clampOverhangToEave: false })).toBeCloseTo(
          WALL_H - 0.15,
          5,
        )
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 4.3, { clampOverhangToEave: true })).toBeCloseTo(WALL_H, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 5.0)).toBeNull()
      } else if (roofType === 'gable') {
        // Ridge along X (width=10), slope along ±Z (halfRun=4, tan=0.5 -> rise=2.0)
        expect(seg.peakY).toBeCloseTo(WALL_H + 2.0, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 0)).toBeCloseTo(WALL_H + 2.0, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 4.9, 0)).toBeCloseTo(WALL_H + 2.0, 5) // ridge extends to gable ends
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 2)).toBeCloseTo(WALL_H + 1.0, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 4)).toBeCloseTo(WALL_H, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 4.3, { clampOverhangToEave: false })).toBeCloseTo(
          WALL_H - 0.15,
          5,
        )
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 4.3, { clampOverhangToEave: true })).toBeCloseTo(WALL_H, 5)
        // Outside gable end (no X overhang on gable)
        expect(evaluateRoofSegmentSurfaceY(seg, 5.2, 0)).toBeNull()
      } else if (roofType === 'hip') {
        // Ridge along X from x=-1 to x=+1 (halfW=5, halfRun=4), hip ends slope down for |x| > 1
        expect(seg.peakY).toBeCloseTo(WALL_H + 2.0, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 0)).toBeCloseTo(WALL_H + 2.0, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 1, 0)).toBeCloseTo(WALL_H + 2.0, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 3, 0)).toBeCloseTo(WALL_H + 1.0, 5) // dX = 5-3 = 2
        expect(evaluateRoofSegmentSurfaceY(seg, 5, 0)).toBeCloseTo(WALL_H, 5)
        // Hip has overhang on X ends too (overhang = 0.4)
        expect(evaluateRoofSegmentSurfaceY(seg, 5.3, 0, { clampOverhangToEave: false })).toBeCloseTo(
          WALL_H - 0.15,
          5,
        )
        expect(evaluateRoofSegmentSurfaceY(seg, 5.3, 0, { clampOverhangToEave: true })).toBeCloseTo(WALL_H, 5)
      } else if (roofType === 'dutch') {
        expect(seg.peakY).toBeCloseTo(WALL_H + 2.0, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 0)).toBeCloseTo(WALL_H + 2.0, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 3, 0)).toBeCloseTo(WALL_H + 1.0, 5)
      } else if (roofType === 'mansard') {
        // inset = min(10, 8) * 0.18 = 1.44; rise = min(2.2, 1.44 * 0.5) = 0.72
        expect(seg.peakY).toBeCloseTo(WALL_H + 0.72, 5)
        // Flat top plateau at center and at dMin >= 1.44
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 0)).toBeCloseTo(WALL_H + 0.72, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 3, 2)).toBeCloseTo(WALL_H + 0.72, 5) // dMin = min(2, 2) = 2 >= 1.44
        // Steep skirt at dMin = 0.72 -> halfway up
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 4 - 0.72)).toBeCloseTo(WALL_H + 0.36, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 4)).toBeCloseTo(WALL_H, 5)
      } else if (roofType === 'conical') {
        // radius = min(10, 8) / 2 = 4; peak = 2.7 + 4*0.5 = 4.7
        expect(seg.peakY).toBeCloseTo(WALL_H + 2.0, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 0)).toBeCloseTo(WALL_H + 2.0, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 2, 0)).toBeCloseTo(WALL_H + 1.0, 5)
        expect(evaluateRoofSegmentSurfaceY(seg, 0, 4)).toBeCloseTo(WALL_H, 5)
        // Diagonal outside circle (3, 3) => dist = 4.2426 <= 4 + 0.4 + 0.02 -> inside overhang!
        expect(evaluateRoofSegmentSurfaceY(seg, 3, 3, { clampOverhangToEave: true })).toBeCloseTo(WALL_H, 5)
        // Strictly outside circle + overhang (4, 4) => dist = 5.66 -> null
        expect(evaluateRoofSegmentSurfaceY(seg, 4, 4)).toBeNull()
      }
    }
  })

  test('swaps width/depth and adds +PI/2 to effYaw for hip, dutch, and mansard when width < depth', () => {
    for (const roofType of ['hip', 'dutch', 'mansard'] as const) {
      const yaw = Math.PI / 6
      const nodes: Record<string, SceneNodeLike> = {
        lvl1: { id: 'lvl1', type: 'level', level: 0 },
        seg: {
          id: 'seg',
          type: 'roof-segment',
          parentId: 'lvl1',
          roofType,
          position: [0, 0, 0],
          rotation: yaw,
          width: 6,
          depth: 10,
          pitch: PITCH_6_12_DEG,
          overhang: 0.3,
        },
      }
      const [seg] = extractCanonicalRoofSegments(nodes, 'lvl1', WALL_H)
      expect(seg).toBeDefined()
      expect(seg!.width).toBe(6)
      expect(seg!.depth).toBe(10)
      expect(seg!.effWidth).toBe(10)
      expect(seg!.effDepth).toBe(6)
      expect(seg!.effYaw).toBeCloseTo(yaw + Math.PI / 2, 6)
      expect(seg!.effCos).toBeCloseTo(Math.cos(yaw + Math.PI / 2), 6)
      expect(seg!.effSin).toBeCloseTo(Math.sin(yaw + Math.PI / 2), 6)

      // Verify ridge runs along original Z axis (rotated by yaw): local (0, 2) => world (2*sin(yaw), 2*cos(yaw))
      const wxRidge = 2 * Math.sin(yaw)
      const wzRidge = 2 * Math.cos(yaw)
      expect(evaluateRoofSegmentSurfaceY(seg!, wxRidge, wzRidge)).toBeCloseTo(seg!.peakY, 5)

      // Verify long eave sits at original local (3, 0) => world (3*cos(yaw), -3*sin(yaw))
      const wxEave = 3 * Math.cos(yaw)
      const wzEave = -3 * Math.sin(yaw)
      expect(evaluateRoofSegmentSurfaceY(seg!, wxEave, wzEave)).toBeCloseTo(WALL_H, 5)
    }

    // Gable does NOT swap when width < depth
    const gableNodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      seg: {
        id: 'seg',
        type: 'roof-segment',
        parentId: 'lvl1',
        roofType: 'gable',
        width: 6,
        depth: 10,
        pitch: PITCH_6_12_DEG,
      },
    }
    const [gSeg] = extractCanonicalRoofSegments(gableNodes, 'lvl1', WALL_H)
    expect(gSeg!.effWidth).toBe(6)
    expect(gSeg!.effDepth).toBe(10)
    expect(gSeg!.effYaw).toBe(0)
  })

  test('strictly preserves pitch === 0 as flat (never defaulting 0 to 6 or 26.57)', () => {
    const nodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      ...makeBoxWalls('w', 'lvl1', 0, 10, 0, 8),
      segZero: {
        id: 'segZero',
        type: 'roof-segment',
        parentId: 'lvl1',
        roofType: 'gable',
        position: [5, 0, 4],
        width: 10,
        depth: 8,
        pitch: 0,
      },
    }
    const shell = compileLevelRoofShell(nodes, 'lvl1', WALL_H)
    expect(shell.segments).toHaveLength(1)
    expect(shell.segments[0]!.pitchDeg).toBe(0)
    expect(shell.segments[0]!.pitchRad).toBe(0)
    expect(shell.segments[0]!.peakY).toBeCloseTo(WALL_H, 6)
    expect(shell.isFlatRoof).toBe(true)
    expect(shell.maxRidgeY).toBeCloseTo(WALL_H, 6)
    expect(shell.roofSurfaceY(5, 4)).toBeCloseTo(WALL_H, 6)
    expect(shell.roofEnvelopeY(5, 4)).toBeCloseTo(WALL_H, 6)

    // Fallback pitch === 0 via option AND via structural:assembly
    const noSegNodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      ...makeBoxWalls('w', 'lvl1', 0, 10, 0, 8),
      asm: { id: 'asm', type: 'structural:assembly', parentId: 'lvl1', roofPitchRise: 0 },
    }
    const flatByAsm = compileLevelRoofShell(noSegNodes, 'lvl1', WALL_H)
    expect(flatByAsm.fallbackPitchRiseOver12).toBe(0)
    expect(flatByAsm.isFlatRoof).toBe(true)
    expect(flatByAsm.roofEnvelopeY(5, 4)).toBeCloseTo(WALL_H, 6)

    const flatByOpt = compileLevelRoofShell(
      { lvl1: { id: 'lvl1', type: 'level', level: 0 }, ...makeBoxWalls('w', 'lvl1', 0, 10, 0, 8) },
      'lvl1',
      WALL_H,
      { fallbackPitchRiseOver12: 0 },
    )
    expect(flatByOpt.fallbackPitchRiseOver12).toBe(0)
    expect(flatByOpt.isFlatRoof).toBe(true)
    expect(flatByOpt.roofEnvelopeY(5, 4)).toBeCloseTo(WALL_H, 6)
  })
})

describe('anatomy/roof — multi-hop nested roof container transforms & cycle safety', () => {
  test('accumulates 2+ nested roof containers (position + 3-tuple Euler yaw) for BOTH scoped levelId and levelId === null', () => {
    // seg local pos (2, 0, 0), rot 0
    // -> roof-inner pos (1, 0, 3), rot [0, PI/2, 0]: (2,0,0) rotated +90deg = (0,0,-2) + (1,0,3) = (1,0,1), yaw = PI/2
    // -> roof-outer pos (10, 0.5, 20), rot PI/2: (1,0,1) rotated +90deg = (1,0,-1) + (10,0.5,20) = (11,0.5,19), yaw = PI
    const nodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      roofOuter: {
        id: 'roofOuter',
        type: 'roof',
        parentId: 'lvl1',
        position: [10, 0.5, 20],
        rotation: Math.PI / 2,
      },
      roofInner: {
        id: 'roofInner',
        type: 'roof',
        parentId: 'roofOuter',
        position: [1, 0, 3],
        rotation: [0, Math.PI / 2, 0],
      },
      seg: {
        id: 'seg',
        type: 'roof-segment',
        parentId: 'roofInner',
        roofType: 'gable',
        position: [2, 0, 0],
        rotation: [0, 0, 0],
        width: 8,
        depth: 6,
        pitch: 26.57,
      },
    }

    // Scoped to lvl1
    const scoped = extractCanonicalRoofSegments(nodes, 'lvl1', 2.7)
    expect(scoped).toHaveLength(1)
    expect(scoped[0]!.cx).toBeCloseTo(11, 6)
    expect(scoped[0]!.cz).toBeCloseTo(19, 6)
    expect(scoped[0]!.eaveY).toBeCloseTo(0.5, 6) // py = 0.5 > 0.05
    expect(scoped[0]!.yaw).toBeCloseTo(Math.PI, 6)

    // Unscoped (levelId === null) — MUST still walk full parent chain before finishing!
    const unscoped = extractCanonicalRoofSegments(nodes, null, 2.7)
    expect(unscoped).toHaveLength(1)
    expect(unscoped[0]!.cx).toBeCloseTo(11, 6)
    expect(unscoped[0]!.cz).toBeCloseTo(19, 6)
    expect(unscoped[0]!.eaveY).toBeCloseTo(0.5, 6)
    expect(unscoped[0]!.yaw).toBeCloseTo(Math.PI, 6)
  })

  test('terminates cleanly on cyclic roof parentId chains without infinite loop', () => {
    const nodes: Record<string, SceneNodeLike> = {
      roofA: { id: 'roofA', type: 'roof', parentId: 'roofB', position: [1, 0, 0], rotation: 0 },
      roofB: { id: 'roofB', type: 'roof', parentId: 'roofA', position: [2, 0, 0], rotation: 0 },
      seg: {
        id: 'seg',
        type: 'roof-segment',
        parentId: 'roofA',
        roofType: 'gable',
        position: [0, 0, 0],
        width: 6,
        depth: 6,
        pitch: 26.57,
      },
    }
    const segs = extractCanonicalRoofSegments(nodes, null, 2.7)
    expect(segs).toHaveLength(1)
    expect(segs[0]!.cx).toBeCloseTo(3, 6)
  })

  test('respects includeHidden flag for hidden roof segments and hidden roof containers', () => {
    const nodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      segVisible: {
        id: 'segVisible',
        type: 'roof-segment',
        parentId: 'lvl1',
        roofType: 'gable',
        width: 8,
        depth: 6,
      },
      segHidden: {
        id: 'segHidden',
        type: 'roof-segment',
        parentId: 'lvl1',
        visible: false,
        roofType: 'flat',
        width: 4,
        depth: 4,
      },
      hiddenContainer: { id: 'hiddenContainer', type: 'roof', parentId: 'lvl1', visible: false },
      segInHiddenRoof: {
        id: 'segInHiddenRoof',
        type: 'roof-segment',
        parentId: 'hiddenContainer',
        roofType: 'shed',
        width: 4,
        depth: 4,
      },
    }
    expect(extractCanonicalRoofSegments(nodes, 'lvl1', 2.7)).toHaveLength(1)
    expect(extractCanonicalRoofSegments(nodes, 'lvl1', 2.7, { includeHidden: true })).toHaveLength(3)
  })
})

describe('anatomy/roof — per-segment spatial adoption & upper-wing seating', () => {
  test('adopts 1-story wing roof onto 1st floor and main roof onto 2nd floor from shared wall-less roof level', () => {
    // 2-story house where 1st floor spans x in [0, 16], z in [0, 8] (main + garage wing x in [10, 16])
    // 2nd floor spans only main block x in [0, 8], z in [0, 8]
    // Wall-less roof level (level: 2) holds BOTH main roof (cx=4, cz=4, w=8, d=8) and garage roof (cx=13, cz=4, w=6, d=8)
    const nodes: Record<string, SceneNodeLike> = {
      bldg: { id: 'bldg', type: 'building' },
      lvl0: { id: 'lvl0', type: 'level', parentId: 'bldg', level: 0, baseElevation: 0 },
      lvl1: { id: 'lvl1', type: 'level', parentId: 'bldg', level: 1, baseElevation: 0 },
      lvlRoof: { id: 'lvlRoof', type: 'level', parentId: 'bldg', level: 2, baseElevation: 0 },
      ...makeBoxWalls('f1-main', 'lvl0', 0, 8, 0, 8, 2.7),
      ...makeBoxWalls('f1-garage', 'lvl0', 10, 16, 0, 8, 2.7),
      ...makeBoxWalls('f2-main', 'lvl1', 0, 8, 0, 8, 2.5),
      roofMain: {
        id: 'roofMain',
        type: 'roof-segment',
        parentId: 'lvlRoof',
        roofType: 'gable',
        position: [4, 0, 4],
        width: 8,
        depth: 8,
        pitch: 26.57,
      },
      roofGarage: {
        id: 'roofGarage',
        type: 'roof-segment',
        parentId: 'lvlRoof',
        roofType: 'gable',
        position: [13, 0, 4],
        width: 6,
        depth: 8,
        pitch: 26.57,
      },
    }

    // Whole-level adoption prefers highest walled level (lvl1)
    expect(shouldAdoptWallLessRoofLevel(nodes, 'lvl1', nodes.lvlRoof!)).toBe(true)
    expect(shouldAdoptWallLessRoofLevel(nodes, 'lvl0', nodes.lvlRoof!)).toBe(false)

    // Per-segment spatial adoption seats garage roof on lvl0 and main roof on lvl1!
    expect(shouldAdoptRoofSegmentOntoLevel(nodes, 'lvl0', nodes.lvlRoof!, 13, 4, 3, 4)).toBe(true)
    expect(shouldAdoptRoofSegmentOntoLevel(nodes, 'lvl1', nodes.lvlRoof!, 13, 4, 3, 4)).toBe(false)
    expect(shouldAdoptRoofSegmentOntoLevel(nodes, 'lvl1', nodes.lvlRoof!, 4, 4, 4, 4)).toBe(true)
    expect(shouldAdoptRoofSegmentOntoLevel(nodes, 'lvl0', nodes.lvlRoof!, 4, 4, 4, 4)).toBe(false)

    // Floating roof with no wall overlap falls back to shouldAdoptWallLessRoofLevel (lvl1)
    expect(shouldAdoptRoofSegmentOntoLevel(nodes, 'lvl1', nodes.lvlRoof!, 50, 50, 2, 2)).toBe(true)
    expect(shouldAdoptRoofSegmentOntoLevel(nodes, 'lvl0', nodes.lvlRoof!, 50, 50, 2, 2)).toBe(false)

    const lvl0Segs = extractCanonicalRoofSegments(nodes, 'lvl0', 2.7)
    expect(lvl0Segs.map((s) => s.id)).toEqual(['roofGarage'])
    expect(lvl0Segs[0]!.adoptedFromWallLessLevel).toBe(true)
    expect(lvl0Segs[0]!.levelId).toBe('lvlRoof')
    expect(lvl0Segs[0]!.eaveY).toBeCloseTo(2.7, 6)

    const lvl1Segs = extractCanonicalRoofSegments(nodes, 'lvl1', 2.5)
    expect(lvl1Segs.map((s) => s.id)).toEqual(['roofMain'])
    expect(lvl1Segs[0]!.adoptedFromWallLessLevel).toBe(true)
    expect(lvl1Segs[0]!.eaveY).toBeCloseTo(2.5, 6)
  })

  test('seats direct upper-level wing roof at levelBaseY + segWallH (does not double-add wallHeightM)', () => {
    const nodes: Record<string, SceneNodeLike> = {
      bldg: { id: 'bldg', type: 'building' },
      lvl0: { id: 'lvl0', type: 'level', parentId: 'bldg', level: 0, baseElevation: 0 },
      lvl1: { id: 'lvl1', type: 'level', parentId: 'bldg', level: 1, baseElevation: 0 },
      ...makeBoxWalls('f1', 'lvl0', 0, 14, 0, 8, 2.7),
      ...makeBoxWalls('f2', 'lvl1', 0, 8, 0, 8, 2.6),
      // Wing roof directly parented to lvl1 at py = 0 with wallHeight = 0.15
      wingRoof: {
        id: 'wingRoof',
        type: 'roof-segment',
        parentId: 'lvl1',
        roofType: 'gable',
        position: [11, 0, 4],
        width: 6,
        depth: 8,
        wallHeight: 0.15,
        pitch: 26.57,
      },
    }

    const segs = extractCanonicalRoofSegments(nodes, 'lvl1', 2.6, { levelBaseY: 0 })
    expect(segs).toHaveLength(1)
    expect(segs[0]!.adoptedFromWallLessLevel).toBe(false)
    // Must be 0 + 0.15 = 0.15, NOT 0 + 2.6 + 0.15 = 2.75!
    expect(segs[0]!.eaveY).toBeCloseTo(0.15, 6)

    // With non-zero levelBaseY (e.g. world coords = 2.7)
    const worldSegs = extractCanonicalRoofSegments(nodes, 'lvl1', 2.6, { levelBaseY: 2.7 })
    expect(worldSegs[0]!.eaveY).toBeCloseTo(2.85, 6)
  })

  test('never adopts roof levels across different buildings', () => {
    const nodes: Record<string, SceneNodeLike> = {
      bldgA: { id: 'bldgA', type: 'building' },
      bldgB: { id: 'bldgB', type: 'building' },
      lvlA: { id: 'lvlA', type: 'level', parentId: 'bldgA', level: 0 },
      lvlB: { id: 'lvlB', type: 'level', parentId: 'bldgB', level: 0 },
      roofB: { id: 'roofB', type: 'level', parentId: 'bldgB', level: 1 },
      ...makeBoxWalls('wa', 'lvlA', 0, 8, 0, 8),
      ...makeBoxWalls('wb', 'lvlB', 0, 8, 0, 8),
    }
    expect(shouldAdoptWallLessRoofLevel(nodes, 'lvlA', nodes.roofB!)).toBe(false)
    expect(shouldAdoptWallLessRoofLevel(nodes, 'lvlB', nodes.roofB!)).toBe(true)
    expect(shouldAdoptRoofSegmentOntoLevel(nodes, 'lvlA', nodes.roofB!, 4, 4, 4, 4)).toBe(false)
    expect(shouldAdoptRoofSegmentOntoLevel(nodes, 'lvlB', nodes.roofB!, 4, 4, 4, 4)).toBe(true)
  })
})

describe('anatomy/roof — LevelRoofShell envelope, AABB min, path clearance & gable corridor', () => {
  const PITCH_6_12_DEG = (Math.atan(0.5) * 180) / Math.PI

  test('roofSurfaceY returns max over overlapping cross-gable segments and null outside; roofEnvelopeY falls back properly', () => {
    const nodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      ...makeBoxWalls('w', 'lvl1', -6, 6, -4, 4, 2.7),
      mainGable: {
        id: 'mainGable',
        type: 'roof-segment',
        parentId: 'lvl1',
        roofType: 'gable',
        position: [0, 0, 0],
        width: 8,
        depth: 8,
        pitch: PITCH_6_12_DEG, // peak at 2.7 + 4*0.5 = 4.7
      },
      crossDormer: {
        id: 'crossDormer',
        type: 'roof-segment',
        parentId: 'lvl1',
        roofType: 'gable',
        position: [0, 0, 3],
        rotation: Math.PI / 2,
        width: 4,
        depth: 4,
        pitch: PITCH_6_12_DEG, // peak at 2.7 + 2*0.5 = 3.7 along x=0, z in [1, 5]
      },
    }
    const shell = compileLevelRoofShell(nodes, 'lvl1', 2.7)
    expect(shell.hasRoofAbove).toBe(true)
    expect(shell.isFlatRoof).toBe(false)
    expect(shell.maxRidgeY).toBeCloseTo(4.7, 5)

    // At (0, 3): mainGable = 2.7 + (4 - 3)*0.5 = 3.2; crossDormer = 2.7 + (2 - 0)*0.5 = 3.7 -> max is 3.7!
    expect(shell.roofSurfaceY(0, 3)).toBeCloseTo(3.7, 5)
    expect(shell.roofEnvelopeY(0, 3)).toBeCloseTo(3.7, 5)

    // At (0, 0): mainGable = 4.7; crossDormer doesn't cover (0, 0)
    expect(shell.roofSurfaceY(0, 0)).toBeCloseTo(4.7, 5)

    // At (5.5, 0): outside both explicit segments -> roofSurfaceY is null, roofEnvelopeY uses synthetic gable over [-6, 6] x [-4, 4]
    expect(shell.roofSurfaceY(5.5, 0)).toBeNull()
    expect(shell.roofEnvelopeY(5.5, 0)).toBeCloseTo(4.7, 5) // ridge of 12x8 synthetic gable at z=0
    expect(shell.roofEnvelopeY(5.5, 2)).toBeCloseTo(3.7, 5) // half-way down slope at z=2
  })

  test('minRoofYOverAabb catches lowest sloping corner of an attic AHU footprint', () => {
    const nodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      ...makeBoxWalls('w', 'lvl1', 0, 12, 0, 8, 2.7),
      hipRoof: {
        id: 'hipRoof',
        type: 'roof-segment',
        parentId: 'lvl1',
        roofType: 'hip',
        position: [6, 0, 4],
        width: 12,
        depth: 8,
        pitch: PITCH_6_12_DEG,
      },
    }
    const shell = compileLevelRoofShell(nodes, 'lvl1', 2.7)
    // Center (6, 4) is at peak 4.7; box [5, 7] x [3, 6] has corner (7, 6) with dz=2 -> y = 2.7 + (4 - 2)*0.5 = 3.7
    expect(shell.minRoofYOverAabb(5, 7, 3, 6)).toBeCloseTo(3.7, 5)
    // Degenerate point AABB
    expect(shell.minRoofYOverAabb(6, 6, 4, 4)).toBeCloseTo(4.7, 5)
  })

  test('isPathClearOfRoof samples every <= 0.35 m and catches mid-segment hip/gable intrusions', () => {
    const nodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      ...makeBoxWalls('w', 'lvl1', 0, 12, 0, 8, 2.7),
      gableRoof: {
        id: 'gableRoof',
        type: 'roof-segment',
        parentId: 'lvl1',
        roofType: 'gable',
        position: [6, 0, 4],
        width: 12,
        depth: 8,
        pitch: PITCH_6_12_DEG, // peak 4.7 at z=4, eave 2.7 at z=0 and z=8
      },
    }
    const shell = compileLevelRoofShell(nodes, 'lvl1', 2.7)

    // Safe ridge corridor path at y = 3.5, halfV = 0.2, default clearance = 0.14 -> top = 3.84 <= 4.7
    const safePath: Vec3[] = [
      [2, 3.5, 4],
      [10, 3.5, 4],
    ]
    expect(shell.isPathClearOfRoof(safePath, 0.2)).toBe(true)

    // Path near eave at z = 7.0 (roof = 3.2), y = 3.0, halfV = 0.15, clearance = 0.14 -> top = 3.29 > 3.2 -> fails!
    const nearEavePath: Vec3[] = [
      [2, 3.0, 7.0],
      [10, 3.0, 7.0],
    ]
    expect(shell.isPathClearOfRoof(nearEavePath, 0.15)).toBe(false)

    // Diagonal path dipping across a lower slope segment in the middle
    const singleLongSeg: Vec3[] = [
      [2, 3.8, 4.0], // roof=4.7, top=4.14 <= 4.7 (ok)
      [10, 3.8, 7.5], // roof=2.95, top=4.14 > 2.95 (fails)
    ]
    expect(shell.isPathClearOfRoof(singleLongSeg, 0.2, 0.14)).toBe(false)

    // Mid-segment violation over a narrow roof peak between two segments? Test a long segment crossing a V-valley!
    const valleyNodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      westWing: {
        id: 'westWing',
        type: 'roof-segment',
        parentId: 'lvl1',
        roofType: 'gable',
        position: [4, 0, 2],
        width: 8,
        depth: 4,
        pitch: PITCH_6_12_DEG, // peak 3.7 at z=2, eave 2.7 at z=4
      },
      eastWing: {
        id: 'eastWing',
        type: 'roof-segment',
        parentId: 'lvl1',
        roofType: 'gable',
        position: [4, 0, 6],
        width: 8,
        depth: 4,
        pitch: PITCH_6_12_DEG, // peak 3.7 at z=6, eave 2.7 at z=4
      },
    }
    const valleyShell = compileLevelRoofShell(valleyNodes, 'lvl1', 2.7)
    // Endpoints at z=2 and z=6 have roofY=3.7 (so y=3.3, halfV=0.1, clearance=0.14 -> 3.54 <= 3.7 passes at endpoints)
    // Midpoint at z=4 is in the valley where roofY=2.7 -> 3.54 > 2.7 MUST fail via dense <=0.35m sampling!
    expect(
      valleyShell.isPathClearOfRoof(
        [
          [4, 3.3, 2],
          [4, 3.3, 6],
        ],
        0.1,
        0.14,
      ),
    ).toBe(false)
  })

  test('lower story beneath a walled upper story reports hasRoofAbove === false and always passes isPathClearOfRoof', () => {
    const nodes: Record<string, SceneNodeLike> = {
      bldg: { id: 'bldg', type: 'building' },
      lvl0: { id: 'lvl0', type: 'level', parentId: 'bldg', level: 0, baseElevation: 0 },
      lvl1: { id: 'lvl1', type: 'level', parentId: 'bldg', level: 1, baseElevation: 0 },
      ...makeBoxWalls('f1', 'lvl0', 0, 10, 0, 8, 2.7),
      ...makeBoxWalls('f2', 'lvl1', 0, 10, 0, 8, 2.7),
    }
    const lowerShell = compileLevelRoofShell(nodes, 'lvl0', 2.7)
    expect(lowerShell.hasRoofAbove).toBe(false)
    expect(lowerShell.roofSurfaceY(5, 4)).toBeNull()
    expect(lowerShell.roofEnvelopeY(5, 4)).toBeCloseTo(2.7, 6)
    expect(lowerShell.safeGableCorridorHalfWidth(3.0, 0.1)).toBeNull()
    expect(
      lowerShell.isPathClearOfRoof(
        [
          [2, 3.5, 4],
          [8, 3.5, 4],
        ],
        0.2,
      ),
    ).toBe(true)

    const upperShell = compileLevelRoofShell(nodes, 'lvl1', 2.7)
    expect(upperShell.hasRoofAbove).toBe(true)
    expect(upperShell.maxRidgeY).toBeCloseTo(4.7, 5)
    // Synthetic 6:12 gable over 10x8 => halfSpan=4, slope=0.5. At y=3.2, clearance=0.1 -> neededRise=0.6 -> halfW = 4 - 1.2 = 2.8
    expect(upperShell.safeGableCorridorHalfWidth(3.2, 0.1)).toBeCloseTo(2.8, 5)
    expect(upperShell.safeGableCorridorHalfWidth(5.0, 0.1)).toBe(0)
  })

  test('safeGableCorridorHalfWidth works for explicit gable, explicit flat, and empty scenes without NaN', () => {
    const gableNodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      seg: {
        id: 'seg',
        type: 'roof-segment',
        parentId: 'lvl1',
        roofType: 'gable',
        width: 12,
        depth: 8,
        pitch: PITCH_6_12_DEG,
      },
    }
    const gableShell = compileLevelRoofShell(gableNodes, 'lvl1', 2.7)
    expect(gableShell.safeGableCorridorHalfWidth(3.2, 0.1)).toBeCloseTo(2.8, 5)
    expect(gableShell.safeGableCorridorHalfWidth(2.4, 0.1)).toBeCloseTo(4.0, 5)
    expect(gableShell.safeGableCorridorHalfWidth(5.0, 0.1)).toBe(0)

    const flatNodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      seg: {
        id: 'seg',
        type: 'roof-segment',
        parentId: 'lvl1',
        roofType: 'flat',
        width: 12,
        depth: 8,
        pitch: 0,
      },
    }
    const flatShell = compileLevelRoofShell(flatNodes, 'lvl1', 2.7)
    expect(flatShell.isFlatRoof).toBe(true)
    expect(flatShell.safeGableCorridorHalfWidth(3.0, 0.1)).toBe(0)

    const emptyShell = compileLevelRoofShell({}, null, 2.7)
    expect(emptyShell.fallbackBounds).toBeNull()
    expect(emptyShell.safeGableCorridorHalfWidth(3.0, 0.1)).toBeNull()
    expect(Number.isFinite(emptyShell.roofEnvelopeY(0, 0))).toBe(true)
  })

  test('handles malformed / NaN fields gracefully with zero NaN outputs', () => {
    const weirdSeg: CanonicalRoofSegment = {
      id: 'manual',
      levelId: null,
      adoptedFromWallLessLevel: false,
      cx: 0,
      cz: 0,
      eaveY: 2.7,
      width: 10,
      depth: 8,
      wallHeightM: 0,
      pitchDeg: 26.57,
      pitchRad: (26.57 * Math.PI) / 180,
      roofType: 'gable',
      yaw: 0,
      cos: 1,
      sin: 0,
      effWidth: 10,
      effDepth: 8,
      effYaw: 0,
      effCos: 1,
      effSin: 0,
      peakY: 4.7,
      overhangM: 0.35,
    }
    expect(Number.isFinite(evaluateRoofSegmentSurfaceY(weirdSeg, 0, 0)!)).toBe(true)

    const nanNodes: Record<string, SceneNodeLike> = {
      lvl1: { id: 'lvl1', type: 'level', level: 0 },
      seg: {
        id: 'seg',
        type: 'roof-segment',
        parentId: 'lvl1',
        position: [Number.NaN, Number.NaN, Number.NaN],
        rotation: Number.NaN,
        width: Number.NaN,
        depth: Number.NaN,
        pitch: Number.NaN,
        wallHeight: Number.NaN,
      },
    }
    const shell = compileLevelRoofShell(nanNodes, 'lvl1', Number.NaN)
    expect(shell.segments).toHaveLength(1)
    expect(Number.isFinite(shell.segments[0]!.cx)).toBe(true)
    expect(Number.isFinite(shell.segments[0]!.eaveY)).toBe(true)
    expect(Number.isFinite(shell.segments[0]!.peakY)).toBe(true)
    expect(Number.isFinite(shell.roofEnvelopeY(0, 0))).toBe(true)
    expect(Number.isFinite(shell.minRoofYOverAabb(-1, 1, -1, 1))).toBe(true)
  })
})
