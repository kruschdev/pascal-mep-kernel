/**
 * Formula-Safe RFC-4180 CSV, Markdown Bid Summary, and IFC4 `IfcCostSchedule` Exporters.
 * Pure zero-dependency TypeScript (`INV-MEP-01`, `INV-BOM-07`).
 */

import { round2 } from '../types'
import type {
  BomCsvView,
  BomUnit,
  IfcCostItemSpec,
  IfcCostScheduleSpec,
  IfcCostValueSpec,
  PascalBomDocument,
} from './types'

/**
 * Neutralize spreadsheet formula injection (`=`, `+`, `-`, `@`, `|`, tab, CR, LF,
 * including after leading whitespace) before RFC-4180 CSV quoting.
 */
export function sanitizeBomCsvCell(value: string | number | undefined | null): string {
  const raw = String(value ?? '')
  const safe = /^[\s]*[=+\-@\t\r\n|]/.test(raw) ? `'${raw}` : raw
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`
  }
  return safe
}

function escapeMd(value: string): string {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function fmtUsd(n: number): string {
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function formatPascalBomCsv(
  doc: PascalBomDocument,
  options: { readonly view?: BomCsvView } = {},
): string {
  const view: BomCsvView = options.view ?? 'contractor'
  const rows: string[] = []
  const pushRow = (cells: readonly (string | number | undefined | null)[]): void => {
    rows.push(cells.map(sanitizeBomCsvCell).join(','))
  }

  if (view === 'summary-by-csi') {
    pushRow([
      'CSI Division',
      'Division Title',
      'Lines',
      'Material ($)',
      'Labor (hrs)',
      'Labor ($)',
      'Equipment ($)',
      'Subtotal ($)',
    ])
    for (const b of doc.summary.byCsiDivision) {
      pushRow([
        b.key,
        b.label,
        b.lineCount,
        b.materialUsd.toFixed(2),
        b.laborHours.toFixed(2),
        b.laborUsd.toFixed(2),
        b.equipmentUsd.toFixed(2),
        b.subtotalUsd.toFixed(2),
      ])
    }
    pushRow([
      'SUBTOTAL',
      'Direct Material + Labor + Equipment',
      doc.summary.lineCount,
      doc.summary.materialSubtotalUsd.toFixed(2),
      doc.summary.laborHoursTotal.toFixed(2),
      doc.summary.laborSubtotalUsd.toFixed(2),
      doc.summary.equipmentSubtotalUsd.toFixed(2),
      round2(
        doc.summary.materialSubtotalUsd +
          doc.summary.laborSubtotalUsd +
          doc.summary.equipmentSubtotalUsd,
      ).toFixed(2),
    ])
    if (doc.summary.markupUsd > 0) {
      pushRow(['MARKUP', `Material Markup (${doc.summary.markupPct}%)`, '', '', '', '', '', doc.summary.markupUsd.toFixed(2)])
    }
    if (doc.summary.salesTaxUsd > 0) {
      pushRow(['TAX', `Sales Tax (${doc.summary.salesTaxPct}%)`, '', '', '', '', '', doc.summary.salesTaxUsd.toFixed(2)])
    }
    pushRow(['TOTAL', 'Grand Total (USD)', '', '', '', '', '', doc.summary.grandTotalUsd.toFixed(2)])
    return `${rows.join('\n')}\n`
  }

  if (view === 'procurement') {
    pushRow([
      'CSI Code',
      'Trade',
      'Scope',
      'SKU',
      'Manufacturer',
      'Series',
      'Description',
      'Callout',
      'Qty',
      'Unit',
      'Unit Mat ($)',
      'Ext Mat ($)',
      'Rooms',
    ])
    for (const l of doc.lines) {
      if (
        l.cost.extendedMaterialUsd === 0 &&
        l.cost.unitMaterialUsd === 0 &&
        (l.cost.extendedLaborUsd > 0 || l.cost.extendedEquipmentUsd > 0 || l.provenance.costScope === 'service')
      ) {
        continue
      }
      pushRow([
        l.classification.csiMasterFormat,
        l.classification.trade,
        l.provenance.costScope,
        l.identity.sku,
        l.identity.manufacturer ?? '',
        l.identity.series ?? '',
        l.identity.name,
        l.identity.nominalCallout ?? '',
        l.cost.quantity,
        l.cost.unitLabel ?? l.cost.unit,
        l.cost.unitMaterialUsd.toFixed(2),
        l.cost.extendedMaterialUsd.toFixed(2),
        l.provenance.rooms.join('; '),
      ])
    }
    pushRow(['', '', '', '', '', '', 'Material Subtotal', '', '', '', '', doc.summary.materialSubtotalUsd.toFixed(2), ''])
    if (doc.summary.markupUsd > 0) {
      pushRow(['', '', '', '', '', '', `Material Markup (${doc.summary.markupPct}%)`, '', '', '', '', doc.summary.markupUsd.toFixed(2), ''])
    }
    if (doc.summary.salesTaxUsd > 0) {
      pushRow(['', '', '', '', '', '', `Sales Tax (${doc.summary.salesTaxPct}%)`, '', '', '', '', doc.summary.salesTaxUsd.toFixed(2), ''])
    }
    if (doc.summary.markupUsd > 0 || doc.summary.salesTaxUsd > 0) {
      const matTotal =
        Math.round((doc.summary.materialSubtotalUsd + doc.summary.markupUsd + doc.summary.salesTaxUsd) * 100) / 100
      pushRow(['', '', '', '', '', '', 'Material Total (USD)', '', '', '', '', matTotal.toFixed(2), ''])
    }
    return `${rows.join('\n')}\n`
  }

  // Default: full contractor 19-column sheet
  pushRow([
    'CSI Code',
    'CSI Div',
    'UniFormat',
    'Trade',
    'Scope',
    'Plugin',
    'SKU',
    'Manufacturer',
    'Description',
    'Callout',
    'Qty',
    'Unit',
    'Unit Mat ($)',
    'Ext Mat ($)',
    'Labor Hrs',
    'Ext Labor ($)',
    'Ext Equip ($)',
    'Line Total ($)',
    'Rooms',
  ])

  for (const l of doc.lines) {
    pushRow([
      l.classification.csiMasterFormat,
      l.classification.csiDivision,
      l.classification.uniFormat,
      l.classification.trade,
      l.provenance.costScope,
      l.provenance.sourcePlugin,
      l.identity.sku,
      l.identity.manufacturer ?? '',
      l.identity.name,
      l.identity.nominalCallout ?? '',
      l.cost.quantity,
      l.cost.unitLabel ?? l.cost.unit,
      l.cost.unitMaterialUsd.toFixed(2),
      l.cost.extendedMaterialUsd.toFixed(2),
      l.cost.extendedLaborHours.toFixed(2),
      l.cost.extendedLaborUsd.toFixed(2),
      l.cost.extendedEquipmentUsd.toFixed(2),
      l.cost.extendedTotalUsd.toFixed(2),
      l.provenance.rooms.join('; '),
    ])
  }

  pushRow([
    'SUBTOTAL',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    'Direct Material + Labor + Equipment',
    '',
    '',
    '',
    '',
    doc.summary.materialSubtotalUsd.toFixed(2),
    doc.summary.laborHoursTotal.toFixed(2),
    doc.summary.laborSubtotalUsd.toFixed(2),
    doc.summary.equipmentSubtotalUsd.toFixed(2),
    (
      doc.summary.materialSubtotalUsd +
      doc.summary.laborSubtotalUsd +
      doc.summary.equipmentSubtotalUsd
    ).toFixed(2),
    '',
  ])
  if (doc.summary.markupUsd > 0) {
    pushRow(['MARKUP', '', '', '', '', '', '', '', `Material Markup (${doc.summary.markupPct}%)`, '', '', '', '', '', '', '', '', doc.summary.markupUsd.toFixed(2), ''])
  }
  if (doc.summary.salesTaxUsd > 0) {
    pushRow(['TAX', '', '', '', '', '', '', '', `Sales Tax (${doc.summary.salesTaxPct}%)`, '', '', '', '', '', '', '', '', doc.summary.salesTaxUsd.toFixed(2), ''])
  }
  pushRow(['TOTAL', '', '', '', '', '', '', '', 'Grand Total (USD)', '', '', '', '', '', '', '', '', doc.summary.grandTotalUsd.toFixed(2), ''])

  return `${rows.join('\n')}\n`
}

export function formatPascalBomMarkdown(doc: PascalBomDocument): string {
  const title = doc.project?.name ? `# Unified Pascal BOM — ${escapeMd(doc.project.name)}` : '# Unified Pascal BOM'
  const lines: string[] = [
    title,
    '',
    `- **Schema**: \`${escapeMd(doc.schemaVersion)}\` | **Generated**: ${escapeMd(doc.generatedAt)}`,
    `- **Lines**: ${doc.summary.lineCount} active (${doc.summary.uniqueSkuCount} unique SKUs, ${doc.summary.supersededLineCount} superseded allowances)`,
    `- **Direct Costs**: Material ${fmtUsd(doc.summary.materialSubtotalUsd)} | Labor ${fmtUsd(doc.summary.laborSubtotalUsd)} (${doc.summary.laborHoursTotal.toFixed(1)} hrs) | Equipment ${fmtUsd(doc.summary.equipmentSubtotalUsd)}`,
    `- **Grand Total**: **${fmtUsd(doc.summary.grandTotalUsd)}**` +
      (doc.summary.markupUsd > 0 ? ` (incl. ${doc.summary.markupPct}% markup ${fmtUsd(doc.summary.markupUsd)})` : '') +
      (doc.summary.salesTaxUsd > 0 ? ` (incl. ${doc.summary.salesTaxPct}% tax ${fmtUsd(doc.summary.salesTaxUsd)})` : ''),
    '',
    '## Summary by CSI MasterFormat Division',
    '',
    '| CSI Division | Lines | Material | Labor Hrs | Labor | Equipment | Subtotal |',
    '| :--- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ]

  for (const b of doc.summary.byCsiDivision) {
    lines.push(
      `| ${escapeMd(b.label)} | ${b.lineCount} | ${fmtUsd(b.materialUsd)} | ${b.laborHours.toFixed(1)} | ${fmtUsd(b.laborUsd)} | ${fmtUsd(b.equipmentUsd)} | ${fmtUsd(b.subtotalUsd)} |`,
    )
  }

  lines.push(
    '',
    '## Summary by Trade',
    '',
    '| Trade | Lines | Material | Labor Hrs | Labor | Equipment | Subtotal |',
    '| :--- | ---: | ---: | ---: | ---: | ---: | ---: |',
  )
  for (const b of doc.summary.byTrade) {
    lines.push(
      `| ${escapeMd(b.label)} | ${b.lineCount} | ${fmtUsd(b.materialUsd)} | ${b.laborHours.toFixed(1)} | ${fmtUsd(b.laborUsd)} | ${fmtUsd(b.equipmentUsd)} | ${fmtUsd(b.subtotalUsd)} |`,
    )
  }

  if (doc.supersededLines.length > 0) {
    lines.push('', `## Deduplicated Allowances (${doc.supersededLines.length})`, '')
    for (const s of doc.supersededLines) {
      lines.push(
        `- \`${escapeMd(s.identity.sku)}\` (${escapeMd(s.identity.name)}): -${fmtUsd(s.cost.extendedMaterialUsd)} — ${escapeMd(s.provenance.supersededReason ?? 'Superseded by finish SKU')}`,
      )
    }
  }

  lines.push('', `> ${escapeMd(doc.disclaimer)}`)
  return `${lines.join('\n')}\n`
}

function unitToIfcQuantityKind(unit: BomUnit): IfcCostItemSpec['quantityKind'] {
  switch (unit) {
    case 'lf':
      return 'IfcQuantityLength'
    case 'sf':
    case 'sy':
    case 'sq':
      return 'IfcQuantityArea'
    case 'cy':
    case 'cf':
    case 'gal':
      return 'IfcQuantityVolume'
    case 'lb':
      return 'IfcQuantityWeight'
    case 'hr':
      return 'IfcQuantityTime'
    default:
      return 'IfcQuantityCount'
  }
}

/**
 * Compile a `PascalBomDocument` into an IFC4 `IfcCostSchedule` / `IfcCostItem` tree
 * grouped by 2-digit CSI MasterFormat division, ready for STEP emission in `pascal-plugin-docs`.
 */
export function buildIfcCostScheduleSpec(doc: PascalBomDocument): IfcCostScheduleSpec {
  const byDiv = new Map<string, { label: string; children: IfcCostItemSpec[]; total: number; mat: number; labor: number; equip: number }>()

  for (const l of doc.lines) {
    const div = l.classification.csiDivision
    let group = byDiv.get(div)
    if (!group) {
      group = {
        label: `Division ${div} - ${l.classification.csiDivisionTitle}`,
        children: [],
        total: 0,
        mat: 0,
        labor: 0,
        equip: 0,
      }
      byDiv.set(div, group)
    }

    const costValues: IfcCostValueSpec[] = []
    if (l.cost.extendedMaterialUsd > 0) {
      costValues.push({
        name: 'Material',
        appliedValueUsd: l.cost.extendedMaterialUsd,
        ...(l.cost.quantity > 0 ? { unitBasis: { quantity: l.cost.quantity, unit: l.cost.unit } } : {}),
      })
    }
    if (l.cost.extendedLaborUsd > 0) {
      costValues.push({
        name: 'Labor',
        appliedValueUsd: l.cost.extendedLaborUsd,
        ...(l.cost.extendedLaborHours > 0 ? { unitBasis: { quantity: l.cost.extendedLaborHours, unit: 'hr' as const } } : {}),
      })
    }
    if (l.cost.extendedEquipmentUsd > 0) {
      costValues.push({
        name: 'Equipment',
        appliedValueUsd: l.cost.extendedEquipmentUsd,
      })
    }
    // ISO 16739-1: `IfcCostItem.CostValues` are summed; never duplicate Material+Labor+Equipment with a Total entry.
    if (costValues.length === 0) {
      costValues.push({
        name: 'Total',
        appliedValueUsd: l.cost.extendedTotalUsd,
      })
    }

    group.children.push({
      identification: l.identity.sku,
      name: l.identity.name,
      ...(l.identity.nominalCallout ? { description: l.identity.nominalCallout } : {}),
      csiMasterFormat: l.classification.csiMasterFormat,
      uniFormat: l.classification.uniFormat,
      quantity: l.cost.quantity,
      unit: l.cost.unit,
      quantityKind: unitToIfcQuantityKind(l.cost.unit),
      costValues,
      ...(l.provenance.nodeIds.length > 0 ? { linkedNodeIds: l.provenance.nodeIds } : {}),
      children: [],
    })
    group.mat = Math.round((group.mat + l.cost.extendedMaterialUsd) * 100) / 100
    group.labor = Math.round((group.labor + l.cost.extendedLaborUsd) * 100) / 100
    group.equip = Math.round((group.equip + l.cost.extendedEquipmentUsd) * 100) / 100
    group.total = Math.round((group.total + l.cost.extendedTotalUsd) * 100) / 100
  }

  // ISO 16739-1: Parent `IfcCostItem`s that nest child `IfcCostItem`s via `IfcRelNests` omit `costValues`
  // so 5D BIM tools sum leaves without 2x/4x double-counting.
  const rootItems: IfcCostItemSpec[] = [...byDiv.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([div, g]) => ({
      identification: `CSI-${div}`,
      name: g.label,
      csiMasterFormat: `${div} 00 00`,
      costValues: [],
      children: g.children,
    }))

  if (doc.summary.markupUsd > 0 || doc.summary.salesTaxUsd > 0) {
    const indirectValues: IfcCostValueSpec[] = []
    if (doc.summary.markupUsd > 0) {
      indirectValues.push({ name: 'Markup', appliedValueUsd: doc.summary.markupUsd })
    }
    if (doc.summary.salesTaxUsd > 0) {
      indirectValues.push({ name: 'SalesTax', appliedValueUsd: doc.summary.salesTaxUsd })
    }
    rootItems.push({
      identification: 'CSI-00-INDIRECT',
      name: 'Division 00 - Markup & Sales Tax',
      csiMasterFormat: '00 00 00',
      costValues: indirectValues,
      children: [],
    })
  }

  return {
    predefinedType: 'PRICEDBILLOFQUANTITIES',
    name: doc.project?.name ? `${doc.project.name} — Multi-Trade BOM` : 'Pascal Multi-Trade BOM',
    status: 'PRELIMINARY',
    updateDate: doc.generatedAt,
    currency: 'USD',
    grandTotalUsd: doc.summary.grandTotalUsd,
    rootItems,
  }
}
