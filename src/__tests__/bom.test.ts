import { describe, expect, test } from 'bun:test'
import {
  PASCAL_BOM_JSON_SCHEMA,
  PASCAL_BOM_SCHEMA_URI,
  PASCAL_BOM_SCHEMA_VERSION,
  applyScenePatch,
  assertValidPascalBomDocument,
  build4dSchedule,
  buildIfcCostScheduleSpec,
  createBomLine,
  diffBomRevisions,
  exportCatalogToPostgresSql,
  formatPascalBomCsv,
  formatPascalBomMarkdown,
  isCompatibleBomSchemaVersion,
  mergePascalBoms,
  migratePascalBomDocument,
  normalizeBomUnit,
  normalizeCsiMasterFormat,
  parseBomSchemaVersion,
  planCatalogSwapPatch,
  projectSceneToCatalogTables,
  resolveClassification,
  sanitizeBomCsvCell,
  sliceBomAtDay,
  validatePascalBomDocument,
} from '../bom/index'

describe('@kruschdev/pascal-mep-kernel/bom (Layer 4)', () => {
  test('normalizes CSI MasterFormat codes and infers ASTM UniFormat II', () => {
    expect(normalizeCsiMasterFormat('224113')).toEqual({
      csiMasterFormat: '22 41 13',
      csiDivision: '22',
      csiDivisionTitle: 'Plumbing',
      wasValid: true,
    })

    const resolved = resolveClassification({
      trade: 'electrical',
      category: 'panels-gear',
    })
    expect(resolved.usedFallback).toBe(false)
    expect(resolved.classification.csiMasterFormat).toBe('26 24 16')
    expect(resolved.classification.uniFormat).toBe('D5010')

    const unknownCat = resolveClassification({
      trade: 'hvac',
      category: 'Unrecognized Widget',
    })
    expect(unknownCat.usedFallback).toBe(true)
    expect(unknownCat.classification.csiDivision).toBe('23')
  })

  test('normalizes compound MEP units into canonical BomUnit + unitLabel', () => {
    expect(normalizeBomUnit('stick (10ft)')).toEqual({ unit: 'stick', unitLabel: 'stick (10ft)' })
    expect(normalizeBomUnit('25 ft coil')).toEqual({ unit: 'coil', unitLabel: '25 ft coil' })
    expect(normalizeBomUnit('sqft')).toEqual({ unit: 'sf', unitLabel: 'sqft' })
    expect(normalizeBomUnit('ea')).toEqual({ unit: 'ea' })
    expect(normalizeBomUnit('pc')).toEqual({ unit: 'ea' })
  })

  test('supersedes generic plumbing allowance material when catalog finish-sku overlaps, while preserving rough-in labor', () => {
    const catalogSku = createBomLine({
      sourcePlugin: 'pascal-plugin-catalog',
      trade: 'fixtures',
      category: 'Kitchen & Bath Fixtures',
      costScope: 'finish-sku',
      sku: 'KOH-K3999-EL',
      manufacturer: 'Kohler',
      name: 'Kohler Highline Classic 1.28 GPF Elongated Toilet',
      csiMasterFormat: '22 41 13',
      quantity: 2,
      unit: 'ea',
      unitMaterialUsd: 249,
      nodeIds: ['sku_toilet_1', 'sku_toilet_2'],
      rooms: ['Primary Bath', 'Powder Room'],
      dedupeKey: 'fixture:water-closet',
    })

    const plumbingAllowance = createBomLine({
      sourcePlugin: 'pascal-plugin-plumbing',
      trade: 'plumbing',
      category: 'Fixtures',
      costScope: 'allowance',
      sku: 'PLB-FIX-WC',
      name: 'Water Closet (Rough-In & Fixture Allowance)',
      csiMasterFormat: '22 41 13',
      quantity: 3,
      unit: 'ea',
      unitMaterialUsd: 290,
      laborHoursPerUnit: 2.5,
      laborRateUsd: 120,
      nodeIds: ['plb_wc_1', 'plb_wc_2', 'plb_wc_3'],
      rooms: ['Primary Bath', 'Powder Room', 'Guest Bath'],
      dedupeKey: 'fixture:water-closet',
    })

    const doc = mergePascalBoms(
      [
        { plugin: 'pascal-plugin-catalog', laborIncluded: false, lines: [catalogSku] },
        { plugin: 'pascal-plugin-plumbing', laborIncluded: true, lines: [plumbingAllowance] },
      ],
      {
        project: { name: 'Test House' },
        materialMarkupPct: 10,
        salesTaxPct: 8,
        taxOnMarkup: false,
      },
    )

    expect(doc.schemaVersion).toBe(PASCAL_BOM_SCHEMA_VERSION)
    expect(validatePascalBomDocument(doc)).toEqual({ valid: true, errors: [] })

    // 2 of 3 WC material allowances superseded ($580 removed), 1 WC allowance remains ($290 + $300 labor),
    // and rough-in labor for the 2 superseded toilets (5 hrs * $120 = $600) is preserved!
    expect(doc.supersededLines).toHaveLength(1)
    expect(doc.supersededLines[0]!.cost.quantity).toBe(2)
    expect(doc.supersededLines[0]!.cost.extendedMaterialUsd).toBe(580)

    // Material subtotal = 2*249 (Kohler) + 1*290 (remaining Guest Bath allowance) = 788
    expect(doc.summary.materialSubtotalUsd).toBe(788)
    // Total labor = 3 * 2.5 hrs = 7.5 hrs * $120 = $900 (ZERO labor lost!)
    expect(doc.summary.laborHoursTotal).toBe(7.5)
    expect(doc.summary.laborSubtotalUsd).toBe(900)
    // Markup = 10% of 788 = 78.80; Tax (taxOnMarkup=false) = 8% of 788 = 63.04
    expect(doc.summary.markupUsd).toBe(78.8)
    expect(doc.summary.salesTaxUsd).toBe(63.04)
    expect(doc.summary.grandTotalUsd).toBe(1829.84)

    expect(doc.diagnostics.some((d) => d.code === 'ALLOWANCE_SUPERSEDED')).toBe(true)
  })

  test('supports direct nodeId superseding under strict-node-id-only policy', () => {
    const skuLine = createBomLine({
      sourcePlugin: 'pascal-plugin-catalog',
      trade: 'electrical',
      category: 'EV Charging',
      costScope: 'finish-sku',
      sku: 'AUT-MAXI-50A',
      name: 'Autel MaxiCharger 50A EVSE',
      csiMasterFormat: '26 27 19',
      quantity: 1,
      unit: 'ea',
      unitMaterialUsd: 549,
      nodeIds: ['node_ev_1'],
    })

    const elcAllowance = createBomLine({
      sourcePlugin: 'pascal-plugin-electrical',
      trade: 'electrical',
      category: 'wiring-devices',
      costScope: 'allowance',
      sku: 'ELC-DEV-EVSE',
      name: 'Level 2 EVSE Charger',
      csiMasterFormat: '26 27 19',
      quantity: 1,
      unit: 'ea',
      unitMaterialUsd: 495,
      laborHoursPerUnit: 1.75,
      laborRateUsd: 115,
      nodeIds: ['elc_ev_1'],
      linkedNodeIds: ['node_ev_1'],
    })

    const doc = mergePascalBoms(
      [
        { plugin: 'pascal-plugin-catalog', laborIncluded: false, lines: [skuLine] },
        { plugin: 'pascal-plugin-electrical', laborIncluded: true, lines: [elcAllowance] },
      ],
      { dedupePolicy: 'strict-node-id-only' },
    )

    expect(doc.supersededLines).toHaveLength(1)
    expect(doc.summary.materialSubtotalUsd).toBe(549)
    expect(doc.summary.laborHoursTotal).toBe(1.75)
    expect(doc.summary.laborSubtotalUsd).toBe(201.25)
  })

  test('neutralizes formula injection in CSV and generates Markdown + IFC4 IfcCostSchedule', () => {
    expect(sanitizeBomCsvCell('=cmd|"/C calc"!A0')).toBe(`"'=cmd|""/C calc""!A0"`)
    expect(sanitizeBomCsvCell('  +SUM(A1:A5)')).toBe(`'  +SUM(A1:A5)`)

    const line = createBomLine({
      sourcePlugin: 'pascal-plugin-structural',
      trade: 'structural',
      category: 'Framing Lumber',
      costScope: 'rough-in',
      sku: 'DF2-2X6-9',
      name: '=2x6 DF#2 9ft Stud',
      quantity: 120,
      unit: 'ea',
      unitMaterialUsd: 8.5,
      levels: ['Level 1'],
      rooms: ['Living Room'],
    })

    const doc = mergePascalBoms(
      [{ plugin: 'pascal-plugin-structural', laborIncluded: false, lines: [line] }],
      { project: { name: 'Formula Test' }, salesTaxPct: 5 },
    )

    const csv = formatPascalBomCsv(doc)
    expect(csv).toContain(`'=2x6 DF#2 9ft Stud`)
    expect(csv).toContain('06 11 00')

    const csiCsv = formatPascalBomCsv(doc, { view: 'summary-by-csi' })
    expect(csiCsv).toContain('06 — Wood, Plastics & Composites')

    const md = formatPascalBomMarkdown(doc)
    expect(md).toContain('# Unified Pascal BOM — Formula Test')
    expect(md).toContain('06 — Wood, Plastics & Composites')

    const ifc = buildIfcCostScheduleSpec(doc)
    expect(ifc.predefinedType).toBe('PRICEDBILLOFQUANTITIES')
    expect(ifc.grandTotalUsd).toBe(1071)
    expect(ifc.rootItems[0]!.identification).toBe('CSI-06')
    expect(ifc.rootItems[0]!.children[0]!.quantityKind).toBe('IfcQuantityCount')
    expect(PASCAL_BOM_JSON_SCHEMA.$schema).toBe('https://json-schema.org/draft/2020-12/schema')
  })

  test('enforces semver 1.x compatibility, financial reconciliation, assertValid, and 1.x migration', () => {
    expect(parseBomSchemaVersion('pascal-bom/1.0')).toEqual({ major: 1, minor: 0 })
    expect(parseBomSchemaVersion('pascal-bom/1.4')).toEqual({ major: 1, minor: 4 })
    expect(parseBomSchemaVersion('bad-version')).toBeNull()

    expect(isCompatibleBomSchemaVersion('pascal-bom/1.0')).toBe(true)
    expect(isCompatibleBomSchemaVersion('pascal-bom/1.3')).toBe(true)
    expect(isCompatibleBomSchemaVersion('pascal-bom/1.3', { strictMinorVersion: true })).toBe(false)
    expect(isCompatibleBomSchemaVersion('pascal-bom/2.0')).toBe(false)

    const validDoc = mergePascalBoms([
      {
        plugin: 'pascal-plugin-structural',
        laborIncluded: false,
        lines: [
          createBomLine({
            sourcePlugin: 'pascal-plugin-structural',
            trade: 'structural',
            category: 'Framing Lumber',
            costScope: 'rough-in',
            sku: 'DF2-2X4-8',
            name: '2x4 DF#2 8ft Stud',
            quantity: 10,
            unit: 'ea',
            unitMaterialUsd: 5,
          }),
        ],
      },
    ])

    expect(validDoc.$schema).toBe(PASCAL_BOM_SCHEMA_URI)
    expect(assertValidPascalBomDocument(validDoc, { strictMinorVersion: true })).toBe(validDoc)

    // Tampered grandTotalUsd fails financial reconciliation check
    const tampered = {
      ...validDoc,
      summary: { ...validDoc.summary, grandTotalUsd: 9999 },
    }
    const tamperedRes = validatePascalBomDocument(tampered)
    expect(tamperedRes.valid).toBe(false)
    expect(tamperedRes.errors.some((e) => e.includes('does not reconcile'))).toBe(true)
    expect(() => assertValidPascalBomDocument(tampered)).toThrow(/Invalid PascalBomDocument/)

    // Migration upgrades a 1.0 draft missing additive optional fields ($schema, taxOnMarkup, regionCostFactor, supersededLines, diagnostics)
    const strippedDraft: Record<string, unknown> = {
      schemaVersion: 'pascal-bom/1.0',
      generatedAt: validDoc.generatedAt,
      pricingContext: {
        currency: 'USD',
        defaultLaborRateUsd: 110,
        materialMarkupPct: 0,
        salesTaxPct: 0,
      },
      pluginsIncluded: validDoc.pluginsIncluded,
      lines: validDoc.lines,
      summary: {
        ...validDoc.summary,
        supersededLineCount: undefined,
        equipmentSubtotalUsd: undefined,
      },
    }
    const migrated = migratePascalBomDocument(strippedDraft)
    expect(migrated.ok).toBe(true)
    if (migrated.ok) {
      expect(migrated.document.$schema).toBe(PASCAL_BOM_SCHEMA_URI)
      expect(migrated.document.pricingContext.taxOnMarkup).toBe(false)
      expect(migrated.document.pricingContext.regionCostFactor).toBe(1)
      expect(migrated.notes.length).toBeGreaterThanOrEqual(4)
    }

    // Major version 2.0 is rejected cleanly
    const v2 = migratePascalBomDocument({ ...validDoc, schemaVersion: 'pascal-bom/2.0' })
    expect(v2.ok).toBe(false)
  })

  test('4D phasing, timeline slicing, bidirectional catalog <-> 3D sync, PostgreSQL SQL, and bitemporal revision diff', () => {
    const rev1Scene = {
      sku_wc_1: {
        id: 'sku_wc_1',
        type: 'catalog:sku-item',
        sku: 'AS-CADET3-EL',
        name: 'American Standard Cadet 3 Toilet',
        customCsiDivision: '22 41 13',
        roomName: 'Primary Bath',
        dimensionsMm: [438, 768, 718],
      },
      str_beam_1: {
        id: 'str_beam_1',
        type: 'structural:beam',
        sku: 'LVL-3.5X11.875',
        name: '3.5x11-7/8 LVL Ridge Beam',
        parentId: 'lvl_1',
      },
    }

    const rev1Doc = mergePascalBoms(
      [
        {
          plugin: 'pascal-plugin-structural',
          laborIncluded: false,
          lines: [
            createBomLine({
              sourcePlugin: 'pascal-plugin-structural',
              trade: 'structural',
              category: 'Engineered Wood & Steel Beams',
              costScope: 'assembly',
              sku: 'LVL-3.5X11.875',
              name: '3.5x11-7/8 LVL Ridge Beam',
              quantity: 24,
              unit: 'lf',
              unitMaterialUsd: 18,
              nodeIds: ['str_beam_1'],
              levels: ['Level 1'],
            }),
          ],
        },
        {
          plugin: 'pascal-plugin-catalog',
          laborIncluded: false,
          lines: [
            createBomLine({
              sourcePlugin: 'pascal-plugin-catalog',
              trade: 'fixtures',
              category: 'Bath Fixtures',
              costScope: 'finish-sku',
              csiMasterFormat: '22 41 13',
              sku: 'AS-CADET3-EL',
              manufacturer: 'American Standard',
              name: 'American Standard Cadet 3 Toilet',
              quantity: 1,
              unit: 'ea',
              unitMaterialUsd: 249,
              nodeIds: ['sku_wc_1'],
              rooms: ['Primary Bath'],
              dedupeKey: 'fixture:water-closet',
            }),
          ],
        },
      ],
      { project: { name: '4D Test House', revisionId: 'rev-1' } },
    )

    // 1. 4D Schedule & Phase Rollups
    expect(rev1Doc.summary.byPhase?.length).toBe(2)
    const schedule = build4dSchedule(rev1Doc)
    expect(schedule.phases.map((p) => p.phaseId)).toEqual(['P02-framing', 'P07-finish-skus'])
    expect(schedule.procurementOrderQueue.length).toBe(2)
    expect(schedule.cumulativeCashflowByDay.at(-1)?.cumulativeDirectUsd).toBe(681)

    // 2. 4D Timeline Slicer at Day 60 (framing installed; finish toilet still future)
    const day60 = sliceBomAtDay(rev1Doc, 60)
    expect(day60.visibleNodeIds).toEqual(['str_beam_1'])
    expect(day60.installedLines.length).toBe(1)
    expect(day60.futureLines.length).toBe(1)

    // At Day 120 (past orderByDay=111 for P07 finish toilet, not yet ordered -> flagged at-risk!)
    const day120 = sliceBomAtDay(rev1Doc, 120)
    expect(day120.atRiskNodeIds).toEqual(['sku_wc_1'])

    // 3. Forward Projection -> Relational Tables + Auto-Ontology PostgreSQL SQL
    const proj = projectSceneToCatalogTables(rev1Doc, {
      sceneId: 'test-4d-house',
      revisionId: 'rev-1',
      nodes: rev1Scene,
    })
    expect(proj.parts.length).toBe(2)
    expect(proj.instances.length).toBe(2)
    expect(proj.equivalences.some((e) => e.ontologyConcept === 'concept:fixture:water-closet')).toBe(true)

    const sql = exportCatalogToPostgresSql(proj)
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS pascal_catalog_parts')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS pascal_scene_instances')
    expect(sql).toContain('concept:fixture:water-closet')
    expect(sql).toContain('AS-CADET3-EL')

    // 4. Reverse Sync: Catalog Swap -> Deterministic ScenePatchOp + Affected Trades + Re-Forge flag
    const patch = planCatalogSwapPatch(
      rev1Scene,
      { csiPrefix: '22 41 13', roomName: 'Primary Bath' },
      {
        sku: 'KOH-K3999-EL',
        name: 'Kohler Highline Classic Toilet',
        manufacturer: 'Kohler',
        unitPriceOverrideUsd: 315,
        dimensionsMm: [450, 780, 730],
        status: 'ordered',
      },
      { revisionId: 'rev-2' },
    )
    expect(patch.matchedNodeIds).toEqual(['sku_wc_1'])
    expect(patch.requiresBrepReforge).toBe(true)
    expect(patch.affectedTrades).toContain('plumbing')

    const rev2Scene = applyScenePatch(rev1Scene, patch)
    expect(rev2Scene.sku_wc_1!.sku).toBe('KOH-K3999-EL')
    expect(rev2Scene.sku_wc_1!.lifecycleStatus).toBe('ordered')
    expect(rev1Scene.sku_wc_1.sku).toBe('AS-CADET3-EL') // pure / immutable

    // 5. Bitemporal BOM Revision Diff (rev-1 vs rev-2)
    const rev2Doc = mergePascalBoms(
      [
        {
          plugin: 'pascal-plugin-structural',
          laborIncluded: false,
          lines: [
            createBomLine({
              sourcePlugin: 'pascal-plugin-structural',
              trade: 'structural',
              category: 'Engineered Wood & Steel Beams',
              costScope: 'assembly',
              sku: 'LVL-3.5X11.875',
              name: '3.5x11-7/8 LVL Ridge Beam',
              quantity: 24,
              unit: 'lf',
              unitMaterialUsd: 20, // lumber price-book increase +$2/lf
              nodeIds: ['str_beam_1'],
              levels: ['Level 1'],
            }),
          ],
        },
        {
          plugin: 'pascal-plugin-catalog',
          laborIncluded: false,
          lines: [
            createBomLine({
              sourcePlugin: 'pascal-plugin-catalog',
              trade: 'fixtures',
              category: 'Bath Fixtures',
              costScope: 'finish-sku',
              csiMasterFormat: '22 41 13',
              sku: 'KOH-K3999-EL',
              manufacturer: 'Kohler',
              name: 'Kohler Highline Classic Toilet',
              quantity: 1,
              unit: 'ea',
              unitMaterialUsd: 315,
              nodeIds: ['sku_wc_1'],
              rooms: ['Primary Bath'],
              dedupeKey: 'fixture:water-closet',
              temporal: { status: 'ordered' },
            }),
          ],
        },
      ],
      { project: { name: '4D Test House', revisionId: 'rev-2' } },
    )

    const diff = diffBomRevisions(rev1Doc, rev2Doc)
    expect(diff.fromRevision).toBe('rev-1')
    expect(diff.toRevision).toBe('rev-2')
    expect(diff.addedLines.map((l) => l.identity.sku)).toEqual(['KOH-K3999-EL'])
    expect(diff.removedLines.map((l) => l.identity.sku)).toEqual(['AS-CADET3-EL'])
    expect(diff.changedLines.length).toBe(1) // LVL beam price increase (+$48)
    expect(diff.deltaGrandTotalUsd).toBe(114) // +$66 toilet upgrade + $48 LVL price increase
  })

  test('/audit-fix regressions: units, temporal NaN, flat-fee labor, shared dedupe pool, IFC4 non-double-count, SQL injection, whitespace selector, __proto__ guard, and penny conservation', () => {
    // 1. normalizeBomUnit: volume/area strings & no unitLabel: undefined leak
    expect(normalizeBomUnit('cu ft').unit).toBe('cf')
    expect(normalizeBomUnit('sq. ft.').unit).toBe('sf')
    expect(normalizeBomUnit('sq yd').unit).toBe('sy')
    expect(Object.hasOwn(normalizeBomUnit(''), 'unitLabel')).toBe(false)

    // 2. inferUniFormatFromCsi: Division 06 finish/sheathing/decking & 07 13 waterproofing
    expect(resolveClassification({ trade: 'surfaces', category: 'trim', csiMasterFormat: '06 22 00' }).classification.uniFormat).toBe('C3010')
    expect(resolveClassification({ trade: 'surfaces', category: 'decking', csiMasterFormat: '06 15 00' }).classification.uniFormat).toBe('G2040')
    expect(resolveClassification({ trade: 'surfaces', category: 'waterproofing', csiMasterFormat: '07 13 00' }).classification.uniFormat).toBe('B2010')
    expect(normalizeCsiMasterFormat('00 72').wasValid).toBe(true)

    // 3. Flat-fee labor preservation & sub-cent material preservation across mergePascalBoms
    const flatLaborLine = createBomLine({
      sourcePlugin: 'pascal-plugin-structural',
      trade: 'structural',
      category: 'Special Inspection',
      costScope: 'service',
      sku: 'FLAT-LAB-1',
      name: 'Flat-Fee Subcontracted Labor',
      quantity: 1,
      unit: 'ls',
      extendedLaborUsd: 500,
    })
    const subCentMatLine = createBomLine({
      sourcePlugin: 'pascal-plugin-electrical',
      trade: 'electrical',
      category: 'consumables',
      costScope: 'consumable',
      sku: 'WIRE-STAPLES',
      name: 'Box of 500 Staples',
      quantity: 500,
      unit: 'ea',
      extendedMaterialUsd: 2,
    })
    const multiLevelLine = createBomLine({
      sourcePlugin: 'pascal-plugin-plumbing',
      trade: 'plumbing',
      category: 'Pipe & Tubing',
      costScope: 'rough-in',
      sku: 'PEX-RISER',
      name: 'PEX Riser',
      quantity: 1,
      unit: 'ea',
      unitMaterialUsd: 10,
      laborHoursPerUnit: 1,
      laborRateUsd: 10,
      levels: ['L1', 'L2', 'L3'],
    })
    const docA = mergePascalBoms([
      { plugin: 'pascal-plugin-structural', laborIncluded: true, lines: [flatLaborLine] },
      { plugin: 'pascal-plugin-electrical', laborIncluded: false, lines: [subCentMatLine] },
      { plugin: 'pascal-plugin-plumbing', laborIncluded: true, lines: [multiLevelLine] },
    ])
    expect(docA.summary.laborSubtotalUsd).toBe(510) // $500 flat-fee NOT wiped to $0!
    expect(docA.summary.materialSubtotalUsd).toBe(12) // $2 sub-cent NOT wiped to $0!
    // Penny conservation & row additivity across 3 levels
    const lvlSum = docA.summary.byLevel.reduce((s, b) => s + b.subtotalUsd, 0)
    expect(Math.round(lvlSum * 100) / 100).toBe(docA.summary.grandTotalUsd)
    for (const b of docA.summary.byLevel) {
      expect(Math.round((b.materialUsd + b.laborUsd + b.equipmentUsd) * 100) / 100).toBe(b.subtotalUsd)
    }

    // 4. Shared dedupe quantity pool: 1 finish SKU on sink-1 cannot cancel BOTH Bath 1 AND Bath 2 allowances!
    const oneFinish = createBomLine({
      sourcePlugin: 'pascal-plugin-catalog',
      trade: 'fixtures',
      category: 'Bath Fixtures',
      costScope: 'finish-sku',
      csiMasterFormat: '22 41 16',
      sku: 'KOH-LAV-1',
      name: 'Kohler Lavatory',
      quantity: 1,
      unit: 'ea',
      unitMaterialUsd: 180,
      nodeIds: ['sink-1'],
      dedupeKey: 'fixture:lavatory',
    })
    const bath1Allow = createBomLine({
      sourcePlugin: 'pascal-plugin-plumbing',
      trade: 'plumbing',
      category: 'Fixtures',
      costScope: 'allowance',
      csiMasterFormat: '22 41 16',
      sku: 'PLB-LAV-1',
      name: 'Lavatory Bath 1',
      quantity: 1,
      unit: 'ea',
      unitMaterialUsd: 240,
      laborHoursPerUnit: 2,
      laborRateUsd: 100,
      nodeIds: ['sink-1'],
      dedupeKey: 'fixture:lavatory',
    })
    const bath2Allow = createBomLine({
      sourcePlugin: 'pascal-plugin-plumbing',
      trade: 'plumbing',
      category: 'Fixtures',
      costScope: 'allowance',
      csiMasterFormat: '22 41 16',
      sku: 'PLB-LAV-2',
      name: 'Lavatory Bath 2',
      quantity: 1,
      unit: 'ea',
      unitMaterialUsd: 240,
      laborHoursPerUnit: 2,
      laborRateUsd: 100,
      nodeIds: ['sink-2'],
      dedupeKey: 'fixture:lavatory',
    })
    const docDedupe = mergePascalBoms([
      { plugin: 'pascal-plugin-catalog', laborIncluded: false, lines: [oneFinish] },
      { plugin: 'pascal-plugin-plumbing', laborIncluded: true, lines: [bath1Allow, bath2Allow] },
    ])
    // Only Bath 1 superseded ($180 Kohler + $240 Bath 2 allowance = $420 material; all $400 labor preserved!)
    expect(docDedupe.supersededLines).toHaveLength(1)
    expect(docDedupe.summary.materialSubtotalUsd).toBe(420)
    expect(docDedupe.summary.laborSubtotalUsd).toBe(400)
    // Preserved rough-in labor line gets recomputed P04-mep-rough phase (not stale P07-finish-skus!)
    const laborOnlyLine = docDedupe.lines.find((l) => l.identity.sku.endsWith('-LABOR'))
    expect(laborOnlyLine?.temporal?.phaseId).toBe('P04-mep-rough')
    // Procurement CSV excludes $0 labor-only line and includes Material Total when tax applies
    const procCsv = formatPascalBomCsv(docDedupe, { view: 'procurement' })
    expect(procCsv).not.toContain('-LABOR')

    // 5. IFC4 IfcCostItem: no parent double-count and no redundant Total in leaf costValues
    const ifcSpec = buildIfcCostScheduleSpec(docDedupe)
    for (const root of ifcSpec.rootItems) {
      if (root.children.length > 0) expect(root.costValues).toHaveLength(0)
      for (const ch of root.children) {
        expect(ch.costValues.some((cv) => cv.name === 'Total')).toBe(false)
      }
    }

    // 6. Temporal NaN clamping, zero-material service lines not flagged as at-risk procurement
    const sliceNaN = sliceBomAtDay(docA, Number.NaN)
    expect(sliceNaN.day).toBe(0)
    expect(sliceNaN.atRiskProcurementLines.every((l) => l.cost.extendedMaterialUsd > 0)).toBe(true)

    // 7. SQL comment injection sanitized, non-ASCII sceneId fallback, whitespace selector safe, __proto__ guard
    const projNonAscii = projectSceneToCatalogTables(
      { ...docA, project: { name: '新築住宅', revisionId: 'rev-1\nDROP TABLE x;--' } },
      { nodes: {} },
    )
    expect(projNonAscii.sceneId).toBe('pascal-scene')
    const sqlOut = exportCatalogToPostgresSql(projNonAscii)
    expect(sqlOut).not.toContain('\nDROP TABLE')
    expect(sqlOut.split('\n').some((l) => l.trim().startsWith('DROP TABLE'))).toBe(false)

    const wsPatch = planCatalogSwapPatch(
      { n1: { id: 'n1', type: 'wall' } },
      { csiPrefix: '   ', roomName: '   ' },
      { sku: 'BAD' },
    )
    expect(wsPatch.matchedNodeIds).toEqual([])

    const protoPatched = applyScenePatch(
      { n1: { id: 'n1', type: 'wall' } },
      {
        revisionId: 'r',
        matchedNodeIds: ['__proto__'],
        ops: [{ op: 'update-node', nodeId: '__proto__', before: {}, after: { polluted: true }, requiresBrepReforge: false, affectedTrades: [] }],
        affectedTrades: [],
        requiresBrepReforge: false,
      },
    )
    expect((protoPatched as any).polluted).toBeUndefined()

    // 8. migratePascalBomDocument rejects negative regionCostFactor instead of silently coercing to 1
    const badFactor = migratePascalBomDocument({
      ...docA,
      pricingContext: { ...docA.pricingContext, regionCostFactor: -1.5 },
    })
    expect(badFactor.ok).toBe(false)

    // 9. exportCatalogToPostgresSql supports includeDdl: false for multi-scene concatenation
    const projA = projectSceneToCatalogTables(docA, {})
    const sqlWithDdl = exportCatalogToPostgresSql(projA)
    const sqlDataOnly = exportCatalogToPostgresSql(projA, { includeDdl: false })
    expect(sqlWithDdl).toContain('CREATE TABLE IF NOT EXISTS pascal_catalog_parts')
    expect(sqlDataOnly).not.toContain('CREATE TABLE')
    expect(sqlDataOnly).toContain('BEGIN;')
    expect(sqlDataOnly).toContain('INSERT INTO pascal_catalog_parts')
    expect(sqlDataOnly).toContain('valid_from = EXCLUDED.valid_from')
  })

  test('Round 3 convergence regressions (multi-validFrom prices, strict ISO/plain-object, 4D scrubber, unit-safe dedupe, multi-hit node, #2 supersededByLineId)', () => {
    // 1. Multi-validFrom price versions on same partId + 3-decimal quantityShare
    const baseLine = createBomLine({
      sourcePlugin: 'pascal-plugin-catalog',
      trade: 'fixtures',
      category: 'Fixtures',
      costScope: 'finish-sku',
      csiMasterFormat: '22 41 13',
      sku: 'KOH-K3999',
      name: 'Toilet',
      quantity: 1,
      unit: 'ea',
      unitMaterialUsd: 250,
      nodeIds: ['n1', 'n2', 'n3'],
      temporal: { validFrom: '2026-01-01T00:00:00.000Z' },
    })
    const secondPriceLine = createBomLine({
      sourcePlugin: 'pascal-plugin-catalog',
      trade: 'fixtures',
      category: 'Fixtures',
      costScope: 'finish-sku',
      csiMasterFormat: '22 41 13',
      sku: 'KOH-K3999',
      name: 'Toilet',
      quantity: 1,
      unit: 'ea',
      unitMaterialUsd: 275,
      nodeIds: ['n4'],
      temporal: { validFrom: '2026-02-01T00:00:00.000Z' },
    })
    const multiPriceDoc = mergePascalBoms([
      { plugin: 'pascal-plugin-catalog', laborIncluded: false, lines: [baseLine, secondPriceLine] },
    ])
    const proj = projectSceneToCatalogTables(multiPriceDoc, {})
    expect(proj.priceVersions.length).toBe(2)
    expect(proj.instances.find((i) => i.nodeId === 'n1')?.quantityShare).toBe(0.333)

    // 2. validatePascalBomDocument rejects arrays for objects, non-ISO timestamps, and rollover dates (Feb 31)
    expect(validatePascalBomDocument({ ...multiPriceDoc, generatedAt: '1' }).valid).toBe(false)
    expect(validatePascalBomDocument({ ...multiPriceDoc, generatedAt: '2026-02-31T00:00:00Z' }).valid).toBe(false)
    expect(validatePascalBomDocument({ ...multiPriceDoc, pricingContext: [] as any }).valid).toBe(false)
    expect(migratePascalBomDocument({ ...multiPriceDoc, pricingContext: ['bad'] as any }).ok).toBe(false)

    // 3. 4D scrubber respects effStart/effEnd when scrubbing backwards or when actualStartDay slips past plannedEndDay
    const lateLine = createBomLine({
      sourcePlugin: 'pascal-plugin-structural',
      trade: 'structural',
      category: 'Framing',
      costScope: 'assembly',
      csiMasterFormat: '06 11 00',
      sku: 'STR-LATE',
      name: 'Late Beam',
      quantity: 1,
      unit: 'ea',
      unitMaterialUsd: 1000,
      temporal: {
        plannedStartDay: 10,
        plannedEndDay: 20,
        actualStartDay: 25,
        status: 'planned',
      },
    })
    const doneLine = createBomLine({
      sourcePlugin: 'pascal-plugin-structural',
      trade: 'structural',
      category: 'Framing',
      costScope: 'assembly',
      csiMasterFormat: '06 11 00',
      sku: 'STR-DONE',
      name: 'Installed Post',
      quantity: 1,
      unit: 'ea',
      unitMaterialUsd: 500,
      temporal: {
        plannedStartDay: 10,
        plannedEndDay: 20,
        actualStartDay: 10,
        actualEndDay: 20,
        status: 'installed',
      },
    })
    const schedDoc = mergePascalBoms([
      { plugin: 'pascal-plugin-structural', laborIncluded: false, lines: [lateLine, doneLine] },
    ])
    const slice0 = sliceBomAtDay(schedDoc, 0)
    expect(slice0.installedLines.length).toBe(0)
    expect(slice0.earnedDirectUsd).toBe(0)
    const slice22 = sliceBomAtDay(schedDoc, 22)
    expect(slice22.installedLines.map((l) => l.identity.sku)).toEqual(['STR-DONE'])
    expect(build4dSchedule(schedDoc).totalDurationDays).toBe(35)

    // 4. normalizeBomUnit & 8-digit CSI MasterFormat Level 4
    expect(normalizeBomUnit('baseboard lf').unit).toBe('lf')
    expect(normalizeBomUnit('10 ft pipe').unit).toBe('stick')
    expect(normalizeBomUnit('sqft/gal').unit).toBe('gal')
    expect(normalizeCsiMasterFormat('26 05 19.16')).toMatchObject({
      csiMasterFormat: '26 05 19',
      wasValid: true,
    })

    // 5. Unit-safe dedupe, multi-hit node quota, and disambiguated #2 supersededByLineId
    const unitMismatchDoc = mergePascalBoms([
      {
        plugin: 'pascal-plugin-catalog',
        laborIncluded: false,
        lines: [
          createBomLine({
            sourcePlugin: 'pascal-plugin-catalog',
            trade: 'surfaces',
            category: 'Tile',
            costScope: 'finish-sku',
            csiMasterFormat: '09 30 00',
            sku: 'TILE-EA',
            name: 'Individual Tile',
            quantity: 100,
            unit: 'ea',
            unitMaterialUsd: 2,
            dedupeKey: 'tile-floor',
          }),
        ],
      },
      {
        plugin: 'pascal-plugin-surfaces',
        laborIncluded: true,
        lines: [
          createBomLine({
            sourcePlugin: 'pascal-plugin-surfaces',
            trade: 'surfaces',
            category: 'Tile',
            costScope: 'allowance',
            csiMasterFormat: '09 30 00',
            sku: 'SURF-TILE',
            name: 'Tile Allowance',
            quantity: 100,
            unit: 'sf',
            unitMaterialUsd: 8,
            dedupeKey: 'tile-floor',
          }),
        ],
      },
    ])
    expect(unitMismatchDoc.supersededLines.length).toBe(0)

    const multiHitDoc = mergePascalBoms([
      {
        plugin: 'pascal-plugin-catalog',
        laborIncluded: false,
        lines: [
          createBomLine({
            sourcePlugin: 'pascal-plugin-catalog',
            trade: 'fixtures',
            category: 'Sconces',
            costScope: 'finish-sku',
            csiMasterFormat: '26 51 00',
            sku: 'SCONCE-A',
            name: 'Sconce A',
            quantity: 1,
            unit: 'ea',
            unitMaterialUsd: 100,
            nodeIds: ['wall-1'],
          }),
          createBomLine({
            sourcePlugin: 'pascal-plugin-catalog',
            trade: 'fixtures',
            category: 'Sconces',
            costScope: 'finish-sku',
            csiMasterFormat: '26 51 00',
            sku: 'SCONCE-A',
            name: 'Sconce A Brass',
            quantity: 1,
            unit: 'ea',
            unitMaterialUsd: 150,
            nodeIds: ['wall-1'],
          }),
        ],
      },
      {
        plugin: 'pascal-plugin-electrical',
        laborIncluded: true,
        lines: [
          createBomLine({
            sourcePlugin: 'pascal-plugin-electrical',
            trade: 'electrical',
            category: 'light-fixtures',
            costScope: 'allowance',
            csiMasterFormat: '26 51 00',
            sku: 'ELC-SCONCE',
            name: 'Sconce Allowance',
            quantity: 2,
            unit: 'ea',
            unitMaterialUsd: 90,
            nodeIds: ['wall-1'],
          }),
        ],
      },
    ])
    expect(multiHitDoc.supersededLines.length).toBe(1)
    expect(multiHitDoc.supersededLines[0]?.cost.quantity).toBe(2)
    const activeIds = new Set(multiHitDoc.lines.map((l) => l.lineId))
    expect(activeIds.has(multiHitDoc.supersededLines[0]!.provenance.supersededByLineId!)).toBe(true)

    // 6. validatePascalBomDocument rejects duplicate lineIds; projectSceneToCatalogTables disambiguates legacy duplicate instanceKeys
    const dupLineDoc = {
      ...multiPriceDoc,
      lines: [multiPriceDoc.lines[0]!, { ...multiPriceDoc.lines[0]! }],
      summary: { ...multiPriceDoc.summary, lineCount: 2 },
    }
    expect(validatePascalBomDocument(dupLineDoc).valid).toBe(false)
    const dupProj = projectSceneToCatalogTables(dupLineDoc as any, {})
    expect(new Set(dupProj.instances.map((i) => i.instanceKey)).size).toBe(dupProj.instances.length)
  })
})
