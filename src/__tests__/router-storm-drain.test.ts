import { describe, expect, test } from 'bun:test'
import {
  TradeOccupancyGrid,
  getPlumbingEquipmentAabb,
  resolveMepRunExtents,
} from '../anatomy/occupancy'
import { inferUniFormatFromCsi, UNIFORMAT_TITLES } from '../bom/taxonomy'
import {
  calculateManningGravityFlow,
  calculateRationalRunoff,
  evaluateStormStorageBalance,
  getStormPipeMinSlopePct,
  largerStormPipeSize,
  routeStormDrainNetwork,
  routeStormDrainRun,
  sizeStormDrainPipe,
} from '../router/storm-drain'

describe('Civil Storm-Drain (SD) Gravity Routing & Hydraulics (`@kruschdev/pascal-mep-kernel`)', () => {
  test('Rational Method & Manning gravity flow size storm pipes monotonically with self-cleansing velocity', () => {
    const runoff = calculateRationalRunoff({
      drainageAreaSqft: 10890, // 0.25 acres
      rainfallInPerHr: 4.0,
      runoffCoeff: 0.9,
    })
    expect(runoff.drainageAreaAcres).toBeCloseTo(0.25, 3)
    expect(runoff.flowCfs).toBeCloseTo(0.9, 3)
    expect(runoff.flowGpm).toBeGreaterThan(400)

    const smallPipe = sizeStormDrainPipe({
      drainageAreaSqft: 1500,
      rainfallInPerHr: 4.0,
      runoffCoeff: 0.85,
      material: 'hdpe-storm',
    })
    expect(smallPipe.recommendedSize).toBe('4"')
    expect(smallPipe.minSlopePct).toBe(1.04)
    expect(smallPipe.velocityOk).toBe(true)

    const largePipe = sizeStormDrainPipe({
      drainageAreaSqft: 30000,
      rainfallInPerHr: 5.0,
      runoffCoeff: 0.9,
      material: 'rcp-concrete',
    })
    expect(['10"', '12"', '15"']).toContain(largePipe.recommendedSize)
    expect(largePipe.fillRatio).toBeLessThanOrEqual(0.85)
    expect(largePipe.fullVelocityFps).toBeGreaterThanOrEqual(2.0)

    const manning12 = calculateManningGravityFlow({
      nominalSize: '12"',
      slopePct: getStormPipeMinSlopePct('12"'),
      material: 'hdpe-storm',
    })
    expect(manning12.fullCapacityCfs).toBeGreaterThan(2.0)
    expect(manning12.velocityOk).toBe(true)
  })

  test('routeStormDrainRun enforces monotonic downhill slope, detours around building footprints & occupancy obstacles, and emits SD segments', () => {
    const buildingFootprint = [
      [0, 0] as const,
      [10, 0] as const,
      [10, 8] as const,
      [0, 8] as const,
    ]
    const occupancy = new TradeOccupancyGrid()
    occupancy.reserveBox({
      id: 'elec_duct_1',
      nodeId: 'elec_duct_1',
      trade: 'electrical',
      kind: 'electrical-conduit',
      label: 'Underground Ductbank',
      aabb: { minX: 4.5, minY: -2.0, minZ: -3.0, maxX: 5.5, maxY: -0.2, maxZ: -1.5 },
      clearanceM: 0.15,
    })

    const res = routeStormDrainRun({
      fromId: 'cb_west',
      toId: 'dw_east',
      from: [-2, -0.8, 4],
      to: [12, -1.2, 4],
      nominalSize: '8"',
      material: 'hdpe-storm',
      drainageAreaSqft: 3500,
      buildingFootprints: [buildingFootprint],
      occupancy,
      reserveOnCommit: true,
      defaultGradeY: 0,
      requiredMinCoverM: 0.6096,
    })

    expect(res.ok).toBe(true)
    expect(res.detoured).toBe(true)
    expect(res.clashObstacleIds).toHaveLength(0)
    expect(res.insufficientHead).toBe(false)
    expect(res.endInvertY).toBeLessThan(res.startInvertY)
    expect(res.slopePct).toBeGreaterThanOrEqual(res.minRequiredSlopePct - 0.01)
    expect(res.undergroundUtilitySegments.length).toBeGreaterThanOrEqual(2)
    expect(res.undergroundUtilitySegments[0]!.trade).toBe('SD')

    // Every path segment must slope strictly non-uphill (dy <= 0)
    for (let i = 1; i < res.path.length; i++) {
      expect(res.path[i]![1]).toBeLessThanOrEqual(res.path[i - 1]![1] + 1e-4)
    }

    // Committed to occupancy grid
    expect(occupancy.obstacles.length).toBeGreaterThan(1)
  })

  test('routeStormDrainRun detects shallow burial cover (concrete blanket) and fixed uphill invert (insufficientHead)', () => {
    const shallow = routeStormDrainRun({
      from: [0, -0.4, 0],
      to: [8, -0.6, 0],
      nominalSize: '12"',
      defaultGradeY: 0,
      requiredMinCoverM: 0.9144, // 36" traffic cover
    })
    expect(shallow.needsConcreteBlanket).toBe(true)
    expect(shallow.blanketLengthM).toBeGreaterThan(0)
    expect(shallow.minObservedCoverM).toBeLessThan(0.9144)

    const uphill = routeStormDrainRun({
      from: [0, -1.2, 0],
      to: [10, -0.8, 0],
      fixTargetInvert: true,
      nominalSize: '6"',
    })
    expect(uphill.ok).toBe(false)
    expect(uphill.insufficientHead).toBe(true)
    // Gravity solver must NEVER route uphill even when target invert is too high
    expect(uphill.endInvertY).toBeLessThan(uphill.startInvertY)
  })

  test('routeStormDrainNetwork wires catch basins, drop inlets, drywells, and infiltration chambers with cumulative flow, invert cascade, and storage balance', () => {
    const net = routeStormDrainNetwork({
      structures: [
        {
          id: 'di_1',
          kind: 'drop-inlet',
          name: 'Yard Drop Inlet NW',
          position: [-3, 0.2, -2],
          contributingAreaSqft: 800,
          outletTargetId: 'cb_1',
        },
        {
          id: 'cb_1',
          kind: 'catch-basin',
          name: 'Driveway Catch Basin',
          position: [2, 0.1, -2],
          contributingAreaSqft: 1400,
          outletTargetId: 'ic_1',
        },
        {
          id: 'cb_2',
          kind: 'catch-basin',
          name: 'Patio Catch Basin',
          position: [6, 0.15, 10],
          contributingAreaSqft: 1000,
          outletTargetId: 'dw_1',
        },
        {
          id: 'ic_1',
          kind: 'infiltration-chamber',
          name: 'Front Infiltration Chamber Bank',
          position: [12, 0, -2],
          storageVolumeCuFt: 260,
          infiltrationRateInPerHr: 1.5,
        },
        {
          id: 'dw_1',
          kind: 'drywell',
          name: 'Backyard Drywell',
          position: [12, 0, 10],
          storageVolumeCuFt: 140,
          infiltrationRateInPerHr: 1.2,
        },
      ],
      designRainfallIn: 1.5,
      rainfallInPerHr: 4.0,
      minPipeSize: '6"',
      requiredMinCoverM: 0.45,
    })

    expect(net.ok).toBe(true)
    expect(net.runs).toHaveLength(3)
    expect(net.disconnectedStructureIds).toHaveLength(0)
    expect(net.storageBalance.sufficient).toBe(true)
    expect(net.storageBalance.totalStorageVolumeCuFt).toBe(400)
    expect(net.peakOutfallFlowCfs).toBeGreaterThan(0)
    expect(net.totalPipeLengthFt).toBeGreaterThan(50)

    const cb1Sched = net.structureSchedule.find((s) => s.id === 'cb_1')!
    const ic1Sched = net.structureSchedule.find((s) => s.id === 'ic_1')!
    expect(cb1Sched.cumulativeAreaSqft).toBe(2200)
    expect(ic1Sched.cumulativeAreaSqft).toBe(2200)
    expect(cb1Sched.invertInY).not.toBeNull()
    expect(cb1Sched.invertOutY).toBeLessThanOrEqual(cb1Sched.invertInY!)
  })

  test('routeStormDrainNetwork guards explicit cycles, surfaces storage deficits, and extracts civil occupancy prisms + G3030 BOM taxonomy', () => {
    const cyclic = routeStormDrainNetwork({
      structures: [
        { id: 'cb_a', kind: 'catch-basin', position: [0, 0, 0], contributingAreaSqft: 4000, outletTargetId: 'cb_b' },
        { id: 'cb_b', kind: 'catch-basin', position: [5, 0, 0], contributingAreaSqft: 4000, outletTargetId: 'cb_a' },
        { id: 'dw_small', kind: 'drywell', position: [10, 0, 0], storageVolumeCuFt: 50, infiltrationRateInPerHr: 0.2 },
      ],
      designRainfallIn: 2.0,
    })
    // Cycle broken cleanly without hanging; cb_b auto-routes to dw_small
    expect(cyclic.runs.length).toBe(2)
    expect(cyclic.storageBalance.sufficient).toBe(false)
    expect(cyclic.storageBalance.overflowCuFt).toBeGreaterThan(0)

    const balance = evaluateStormStorageBalance({
      structures: [
        { id: 'cb_1', kind: 'catch-basin', position: [0, 0, 0], contributingAreaSqft: 2000 },
        { id: 'out_1', kind: 'outfall', position: [10, 0, 0] },
      ],
    })
    expect(balance.sufficient).toBe(true)
    expect(balance.overflowCuFt).toBe(0)

    // Occupancy prisms for all 4 civil structures + civil pipe diameters
    const cbBox = getPlumbingEquipmentAabb({
      id: 'cb1',
      type: 'plumbing:equipment',
      equipmentKind: 'catch-basin',
      position: [2, 0, 3],
    })
    expect(cbBox).not.toBeNull()
    expect(cbBox!.minY).toBeCloseTo(-1.22, 2)
    expect(cbBox!.maxY).toBeCloseTo(0.03, 2)

    const icBox = getPlumbingEquipmentAabb({
      id: 'ic1',
      type: 'plumbing:equipment',
      equipmentKind: 'infiltration-chamber',
      position: [8, 0, 3],
    })
    expect(icBox).not.toBeNull()
    expect(icBox!.maxZ - icBox!.minZ).toBeCloseTo(2.13, 2)

    const pipe12 = resolveMepRunExtents({
      id: 'sd1',
      type: 'plumbing:pipe-run',
      system: 'storm-drain',
      nominalSize: '12"',
    })
    expect(pipe12.halfXZ).toBeCloseTo(0.162, 3)

    // Layer 4 BOM UniFormat G3030 taxonomy for CSI Division 33
    expect(UNIFORMAT_TITLES.G3030).toBe('Storm Sewer & Site Drainage')
    expect(inferUniFormatFromCsi('33 42 13', 'plumbing')).toBe('G3030')
    expect(inferUniFormatFromCsi('33 46 16', 'plumbing')).toBe('G3030')
    expect(inferUniFormatFromCsi('33 49 13', 'plumbing')).toBe('G3030')
    // Non-storm Division 33 utilities must NOT be misclassified as G3030
    expect(inferUniFormatFromCsi('33 71 19', 'electrical')).toBe('D5020')
  })

  test('Phase 1 Gemini 4 Carbon /audit-fix regressions: exact 2D footprint clearance, detour head & manhole-drop slope, prototype/NaN guards, overflow-chained sinks & isolated storage balance', () => {
    // 1. Exact 2D footprint intersection catches 1.9 m narrow foundation along a 200 m trench (no 64-step tunneling)
    const longDetour = routeStormDrainRun({
      from: [-50, -0.8, 1],
      to: [150, -3.5, 1],
      nominalSize: '24"',
      buildingFootprints: [[[0.6, -2], [2.5, -2], [2.5, 4], [0.6, 4]]],
      footprintMarginM: 0.45,
    })
    expect(longDetour.ok).toBe(true)
    expect(longDetour.detoured).toBe(true)

    // 2a. fixTargetInvert: true adapts natural slope per candidate length so detours don't falsely fail insufficientHead
    const fixedDetour = routeStormDrainRun({
      from: [-2, -0.8, 4],
      to: [12, -1.2, 4],
      fixTargetInvert: true,
      nominalSize: '8"',
      buildingFootprints: [[[0, 0], [10, 0], [10, 8], [0, 8]]],
    })
    expect(fixedDetour.ok).toBe(true)
    expect(fixedDetour.detoured).toBe(true)
    expect(fixedDetour.insufficientHead).toBe(false)

    // 2b. Vertical manhole drop does NOT corrupt reported trench pipe slopePct
    const manholeDrop = routeStormDrainRun({
      from: [0, -0.8, 0],
      to: [10, -2.5, 0],
      fixTargetInvert: true,
      nominalSize: '8"',
      slopePct: 0.5,
    })
    expect(manningFinite(manholeDrop.slopePct)).toBe(true)
    expect(manholeDrop.slopePct).toBeCloseTo(0.5, 2)
    expect(manholeDrop.endInvertY).toBeCloseTo(-2.5, 2)

    // 3. Object.prototype keys & unknown sizes never poison results with NaN
    const protoManning = calculateManningGravityFlow({
      nominalSize: '6"',
      slopePct: 1,
      material: 'toString' as never,
    })
    expect(Number.isFinite(protoManning.fullCapacityCfs)).toBe(true)
    expect(getStormPipeMinSlopePct('3"' as never)).toBe(1.04)
    const protoNet = routeStormDrainNetwork({
      structures: [{ id: 's1', kind: 'constructor' as never, position: [0, 0, 0] }],
    })
    expect(protoNet.structureSchedule).toHaveLength(0)

    // 4a. Overflow-chained sink (cb -> ic -> outfall) does NOT double-count peakOutfallFlowCfs
    const chained = routeStormDrainNetwork({
      structures: [
        { id: 'cb_1', kind: 'catch-basin', position: [0, 0, 0], contributingAreaSqft: 4356, outletTargetId: 'ic_1' },
        { id: 'ic_1', kind: 'infiltration-chamber', position: [6, -0.2, 0], outletTargetId: 'out_1' },
        { id: 'out_1', kind: 'outfall', position: [12, -0.5, 0] },
      ],
      rainfallInPerHr: 4.0,
      defaultRunoffCoeff: 0.85,
    })
    expect(chained.peakOutfallFlowCfs).toBeCloseTo(0.34, 2) // NOT 0.68!

    // 4b. Unrelated outfall does NOT mask storage deficit on an isolated drywell subnetwork
    const splitSite = routeStormDrainNetwork({
      structures: [
        { id: 'cb_front', kind: 'catch-basin', position: [0, 0, 0], contributingAreaSqft: 1000, outletTargetId: 'out_front' },
        { id: 'out_front', kind: 'outfall', position: [6, -0.3, 0] },
        { id: 'cb_back', kind: 'catch-basin', position: [0, 0, 12], contributingAreaSqft: 10000, outletTargetId: 'dw_back' },
        { id: 'dw_back', kind: 'drywell', position: [8, -0.3, 12], storageVolumeCuFt: 50, infiltrationRateInPerHr: 0.2 },
      ],
      designRainfallIn: 1.5,
    })
    expect(splitSite.storageBalance.sufficient).toBe(false)
    expect(splitSite.storageBalance.overflowCuFt).toBeGreaterThan(800)

    // 5. Explicit flowCfs: 0 respected + hydraulics slope matches explicit nominalSize + outfall prism
    const zeroFlow = sizeStormDrainPipe({ flowCfs: 0, drainageAreaSqft: 5000 })
    expect(zeroFlow.designFlowCfs).toBe(0)
    expect(zeroFlow.recommendedSize).toBe('4"')

    const smallOnLargeFlow = routeStormDrainRun({
      from: [0, -0.8, 0],
      to: [8, -1.0, 0],
      nominalSize: '4"',
      drainageAreaSqft: 30000,
    })
    expect(smallOnLargeFlow.hydraulics.minSlopePct).toBe(1.04)

    const outBox = getPlumbingEquipmentAabb({
      id: 'out1',
      type: 'plumbing:equipment',
      equipmentKind: 'outfall',
      position: [12, 0, 0],
    })
    expect(outBox).not.toBeNull()
    expect(outBox!.minY).toBeCloseTo(-1.0, 2)
  })

  test('Phase 4 delta audit regressions: sink-to-inlet cycle guard & hillside maxTargetInvertY cap', () => {
    // 1. Explicit sink -> inlet link must NOT cause Pass B to auto-route inlet -> sink into a 2-cycle
    const cyclicAttempt = routeStormDrainNetwork({
      structures: [
        { id: 'ic_1', kind: 'infiltration-chamber', position: [0, 0, 0], outletTargetId: 'cb_1' },
        { id: 'cb_1', kind: 'catch-basin', position: [6, -0.2, 0], contributingAreaSqft: 1200 },
      ],
    })
    expect(cyclicAttempt.ok).toBe(false)
    expect(cyclicAttempt.disconnectedStructureIds).toContain('cb_1')
    // Kahn's sort still routes the valid explicit ic_1 -> cb_1 edge cleanly without dropping the graph
    expect(cyclicAttempt.runs).toHaveLength(1)
    expect(cyclicAttempt.runs[0]!.fromId).toBe('ic_1')
    expect(cyclicAttempt.runs[0]!.toId).toBe('cb_1')

    // 2. Steep hillside terrain: pipe from elevated inlet to lower drywell must drop to <= dst.initialInvertY,
    // never floating above the downstream structure's rimElevationY
    const hillside = routeStormDrainNetwork({
      structures: [
        { id: 'cb_top', kind: 'catch-basin', position: [0, 3.0, 0], contributingAreaSqft: 1800 },
        { id: 'dw_bottom', kind: 'drywell', position: [10, 0.0, 0], storageVolumeCuFt: 250 },
      ],
    })
    expect(hillside.ok).toBe(true)
    expect(hillside.runs).toHaveLength(1)
    const hillRun = hillside.runs[0]!
    // Downstream drywell default rim is 0.0 m and initialInvertY is -0.91 m
    expect(hillRun.endInvertY).toBeLessThanOrEqual(-0.91 + 1e-3)
    expect(hillRun.endInvertY).toBeLessThan(0.0)
    // Verify strict monotonic downhill along every segment (dy <= 0)
    for (let i = 1; i < hillRun.path.length; i++) {
      expect(hillRun.path[i]![1]).toBeLessThanOrEqual(hillRun.path[i - 1]![1] + 1e-6)
    }
    const dwRow = hillside.structureSchedule.find((s) => s.id === 'dw_bottom')
    expect(dwRow).toBeDefined()
    expect(dwRow!.invertInY).not.toBeNull()
    expect(dwRow!.invertInY!).toBeLessThan(dwRow!.rimElevationY)
  })

  test('Round 3 Carbon audit regressions: invalid minSize normalization, rounding consistency, 15mm invert snap, Pass B dead-end guard, terminal sink invertOutY & disconnected outfall-only storage hygiene', () => {
    // 1. Unknown minSize / largerStormPipeSize normalize safely to valid storm pipe sizes
    expect(largerStormPipeSize('invalidA' as never, 'invalidB' as never)).toBe('4"')
    expect(largerStormPipeSize('invalid' as never, '8"')).toBe('8"')
    const badMin = sizeStormDrainPipe({ flowCfs: 0.1, minSize: 'invalid' as never })
    expect(badMin.recommendedSize).toBe('4"')

    // 2. Storage balance boundary: sufficient === false strictly aligns with rounded overflowCuFt > 0
    const tinyDelta = evaluateStormStorageBalance({
      structures: [
        { id: 'cb_b', kind: 'catch-basin', position: [0, 0, 0], contributingAreaSqft: 1000.01, runoffCoeff: 1.0 },
        { id: 'dw_b', kind: 'drywell', position: [5, 0, 0], storageVolumeCuFt: 100, infiltrationRateInPerHr: 0 },
      ],
      designRainfallIn: 1.2, // 1000.01 * (1.2 / 12) = 100.001 cu ft vs 100 cu ft -> round2(0.001) = 0
      drawdownHours: 0,
    })
    expect(tinyDelta.overflowCuFt).toBe(0)
    expect(tinyDelta.sufficient).toBe(true)

    // 3. 15 mm dead-band downhill snap updates actualSlopePct/hydraulics, and short stub emits vertical drop instead of >8% scouring slope
    const snapped = routeStormDrainRun({
      from: [0, -1.0, 0],
      to: [10, -1.112, 0], // natural fall at 1.04% = -1.104 m, target is -1.112 m (8 mm lower, within 15 mm)
      fixTargetInvert: true,
      nominalSize: '6"',
      slopePct: 1.04,
    })
    expect(snapped.ok).toBe(true)
    expect(snapped.endInvertY).toBeCloseTo(-1.112, 3)
    expect(snapped.slopePct).toBeCloseTo(1.12, 2)
    expect(snapped.hydraulics.designSlopePct).toBeCloseTo(1.12, 2)

    const shortStub = routeStormDrainRun({
      from: [0, -1.0, 0],
      to: [0.1, -1.015, 0], // 14 mm gap over 0.1 m would be 15% if snapped -> must drop vertically instead
      fixTargetInvert: true,
      nominalSize: '6"',
      slopePct: 1.04,
    })
    expect(shortStub.ok).toBe(true)
    expect(shortStub.endInvertY).toBeCloseTo(-1.015, 3)
    expect(shortStub.slopePct).toBeLessThan(2.0) // vertical drop used, NOT snapped to 15% scouring slope
    expect(shortStub.hydraulics.velocityOk).toBe(true)

    // 4. Pass B avoids chaining inletA into a dead-end inletB (cycle OR gravity-stranded fixed invert)
    const noDeadEndChain = routeStormDrainNetwork({
      structures: [
        { id: 'cb_a', kind: 'catch-basin', position: [0, 0.2, 0], contributingAreaSqft: 800 },
        { id: 'cb_b', kind: 'catch-basin', position: [4, 0.0, 0], contributingAreaSqft: 800 },
        { id: 'dw_c', kind: 'drywell', position: [10, -0.2, 0], storageVolumeCuFt: 300, outletTargetId: 'cb_b' },
      ],
    })
    const runFromA = noDeadEndChain.runs.find((r) => r.fromId === 'cb_a')
    expect(runFromA).toBeDefined()
    expect(runFromA!.toId).toBe('dw_c') // routed directly to reachable sink, NOT stranded into cb_b!

    const noGravityTrap = routeStormDrainNetwork({
      structures: [
        { id: 'cb_hi', kind: 'catch-basin', position: [0, 1.0, 0], contributingAreaSqft: 800 },
        { id: 'cb_lo', kind: 'catch-basin', position: [4, -1.0, 0], invertElevationY: -2.0, contributingAreaSqft: 800 },
        { id: 'dw_mid', kind: 'drywell', position: [10, 0.0, 0], invertElevationY: -0.5, storageVolumeCuFt: 300 },
      ],
    })
    const runFromHi = noGravityTrap.runs.find((r) => r.fromId === 'cb_hi')
    expect(runFromHi).toBeDefined()
    expect(runFromHi!.toId).toBe('dw_mid') // skips gravity-stranded cb_lo (-2.0 m < -0.5 m)

    // 5. Terminal sink (downstreamId: null) keeps invertOutY === invertInY (no bogus junctionDropM subtraction)
    const simpleNet = routeStormDrainNetwork({
      structures: [
        { id: 'cb_s', kind: 'catch-basin', position: [0, 0, 0], contributingAreaSqft: 1000 },
        { id: 'dw_s', kind: 'drywell', position: [10, 0, 0], storageVolumeCuFt: 250 },
      ],
      junctionDropM: 0.05,
    })
    const dwSched = simpleNet.structureSchedule.find((s) => s.id === 'dw_s')!
    expect(dwSched.downstreamId).toBeNull()
    expect(dwSched.invertInY).not.toBeNull()
    expect(dwSched.invertOutY).toBeCloseTo(dwSched.invertInY!, 3)

    // 6. Disconnected multi-inlet dead-end chain on outfall-only site flags ALL stranded inlets & emits NO spurious storage deficit
    const outfallWithChain = routeStormDrainNetwork({
      structures: [
        { id: 'out_1', kind: 'outfall', position: [0, 0, 0], outletTargetId: 'cb_2' },
        { id: 'cb_1', kind: 'catch-basin', position: [6, 0, 0], contributingAreaSqft: 3000, outletTargetId: 'cb_2' },
        { id: 'cb_2', kind: 'catch-basin', position: [12, -0.2, 0], contributingAreaSqft: 0 },
      ],
    })
    expect(outfallWithChain.disconnectedStructureIds).toContain('cb_2')
    expect(outfallWithChain.disconnectedStructureIds).toContain('cb_1')
    expect(outfallWithChain.warnings.some((w) => w.includes('Subsurface storm storage deficit'))).toBe(false)

    // 7. Shallow catch basin (structureDepthM: 0.5) clamps default invert to rim - 0.25 m (matching CAD & snap ports)
    const shallowNet = routeStormDrainNetwork({
      structures: [
        { id: 'cb_sh', kind: 'catch-basin', position: [0, 0, 0], structureDepthM: 0.5, contributingAreaSqft: 600 },
        { id: 'dw_sh', kind: 'drywell', position: [6, 0, 0], storageVolumeCuFt: 200 },
      ],
    })
    expect(shallowNet.runs[0]!.startInvertY).toBeCloseTo(-0.25, 2)
  })
})

function manningFinite(n: number): boolean {
  return typeof n === 'number' && Number.isFinite(n)
}
