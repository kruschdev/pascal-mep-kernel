/**
 * CSI MasterFormat 2020 & ASTM UniFormat II Taxonomy Tables + Unit Normalization.
 * Pure zero-dependency TypeScript (`INV-MEP-01` / `INV-BOM-02`).
 */

import type { BomClassification, BomTradeId, BomUnit } from './types'

export const BOM_TRADE_LABELS: Readonly<Record<BomTradeId, string>> = {
  structural: 'Structural & Framing',
  plumbing: 'Plumbing & DWV',
  hvac: 'HVAC & Mechanical',
  electrical: 'Electrical & Solar',
  surfaces: 'Surfaces, Envelope & Finishes',
  fenestration: 'Windows & Doors',
  fixtures: 'Kitchen, Bath & Appliances',
  furnishings: 'Furnishings & FF&E',
  outdoor: 'Site, Landscape & Outdoor',
}

export const CSI_DIVISION_TITLES: Readonly<Record<string, string>> = {
  '00': 'Procurement & Contracting',
  '01': 'General Requirements',
  '02': 'Existing Conditions',
  '03': 'Concrete',
  '04': 'Masonry',
  '05': 'Metals',
  '06': 'Wood, Plastics & Composites',
  '07': 'Thermal & Moisture Protection',
  '08': 'Openings',
  '09': 'Finishes',
  '10': 'Specialties',
  '11': 'Equipment',
  '12': 'Furnishings',
  '13': 'Special Construction',
  '14': 'Conveying Equipment',
  '21': 'Fire Suppression',
  '22': 'Plumbing',
  '23': 'Heating, Ventilating & Air Conditioning (HVAC)',
  '25': 'Integrated Automation',
  '26': 'Electrical',
  '27': 'Communications',
  '28': 'Electronic Safety & Security',
  '31': 'Earthwork',
  '32': 'Exterior Improvements',
  '33': 'Utilities',
  '48': 'Electrical Power Generation',
}

export const UNIFORMAT_TITLES: Readonly<Record<string, string>> = {
  A1010: 'Standard Foundations',
  A1020: 'Special Foundations',
  A1030: 'Slab on Grade',
  B1010: 'Floor Construction & Framing',
  B1020: 'Roof Construction',
  B2010: 'Exterior Walls & Cladding',
  B2020: 'Exterior Windows',
  B2030: 'Exterior Doors',
  B3010: 'Roof Coverings',
  C1010: 'Partitions & Fireblocking',
  C1020: 'Interior Doors',
  C3010: 'Wall Finishes',
  C3020: 'Floor Finishes',
  C3030: 'Ceiling Finishes',
  D2010: 'Plumbing Fixtures',
  D2020: 'Domestic Water Distribution',
  D2030: 'Sanitary Waste & Vent',
  D2090: 'Other Plumbing Systems',
  D3020: 'Heat Generating & Cooling Systems',
  D3040: 'HVAC Distribution Systems',
  D3060: 'Controls & Instrumentation',
  D5010: 'Electrical Service & Distribution',
  D5020: 'Lighting & Branch Wiring',
  D5090: 'Other Electrical & Solar ESS',
  E1090: 'Residential Appliances & Equipment',
  E2010: 'Fixed Furnishings & Casework',
  E2020: 'Movable Furnishings',
  G2020: 'Parking & Paving',
  G2030: 'Pedestrian Paving & Hardscape',
  G2040: 'Site Development & Fencing',
  G2050: 'Landscaping & Grading',
  G3010: 'Site Water Supply',
  G3020: 'Site Sanitary Sewer',
  G3030: 'Storm Sewer & Site Drainage',
  Z1000: 'General & Unclassified',
}

const VALID_CSI_8_RE = /^(\d{2})\s*(\d{2})\s*(\d{2})\s*(\d{2})$/
const VALID_CSI_RE = /^(\d{2})\s*(\d{2})\s*(\d{2})$/
const PARTIAL_CSI_4_RE = /^(\d{2})\s*(\d{2})$/
const PARTIAL_CSI_2_RE = /^(\d{2})$/

export function normalizeCsiMasterFormat(raw?: string): {
  readonly csiMasterFormat: string
  readonly csiDivision: string
  readonly csiDivisionTitle: string
  readonly wasValid: boolean
} {
  const cleaned = typeof raw === 'string' ? raw.trim().replace(/[-.]+/g, ' ').replace(/\s+/g, ' ') : ''
  let code = '00 00 00'
  let wasValid = false

  const m8 = VALID_CSI_8_RE.exec(cleaned)
  const m6 = m8 ? null : VALID_CSI_RE.exec(cleaned)
  if (m8) {
    code = `${m8[1]} ${m8[2]} ${m8[3]}`
    wasValid = code !== '00 00 00'
  } else if (m6) {
    code = `${m6[1]} ${m6[2]} ${m6[3]}`
    wasValid = code !== '00 00 00'
  } else {
    const m4 = PARTIAL_CSI_4_RE.exec(cleaned)
    if (m4) {
      code = `${m4[1]} ${m4[2]} 00`
      wasValid = code !== '00 00 00'
    } else {
      const m2 = PARTIAL_CSI_2_RE.exec(cleaned)
      if (m2) {
        code = `${m2[1]} 00 00`
        wasValid = m2[1] !== '00'
      }
    }
  }

  const csiDivision = code.slice(0, 2)
  const csiDivisionTitle = Object.prototype.hasOwnProperty.call(CSI_DIVISION_TITLES, csiDivision)
    ? CSI_DIVISION_TITLES[csiDivision]!
    : `Division ${csiDivision}`

  return { csiMasterFormat: code, csiDivision, csiDivisionTitle, wasValid }
}

export function inferUniFormatFromCsi(csiMasterFormat: string, trade?: BomTradeId): string {
  const norm = normalizeCsiMasterFormat(csiMasterFormat).csiMasterFormat
  const div = norm.slice(0, 2)
  const sec = norm.slice(0, 5)

  if (sec === '31 63') return 'A1020'
  if (sec === '31 22' || sec === '31 23') return 'G2050'
  if (sec === '32 13' || sec === '32 14') return 'G2030'
  if (sec === '32 31') return 'G2040'
  if (div === '32') return 'G2040'
  if (sec === '33 11' || sec === '33 12' || sec === '33 14') return 'G3010'
  if (sec === '33 31' || sec === '33 32' || sec === '33 34' || sec === '33 36') return 'G3020'
  if (sec.startsWith('33 4') || (sec === '33 05' && (!trade || trade === 'plumbing'))) return 'G3030'
  if (div === '31') return 'A1020'

  if (div === '03') return 'A1010'
  if (div === '04') return 'B2010'
  if (div === '05') return 'B1010'
  if (sec === '06 15') return 'G2040'
  if (sec === '06 16') return 'B2010'
  if (sec === '06 22' || sec === '06 42') return 'C3010'
  if (div === '06') return 'B1010'
  if (sec === '07 13' || sec === '07 21' || sec === '07 46') return 'B2010'
  if (sec === '07 31' || sec === '07 41' || sec === '07 52') return 'B3010'
  if (sec === '07 84') return 'C1010'
  if (div === '07') return 'B3010'

  if (sec === '08 51' || sec === '08 52' || sec === '08 53' || sec === '08 54') return 'B2020'
  if (sec === '08 11' || sec === '08 14' || sec === '08 32' || sec === '08 36') return 'B2030'
  if (div === '08') return 'B2020'

  if (sec === '09 24') return 'B2010'
  if (sec === '09 29' || sec === '09 91') return 'C3010'
  if (sec === '09 30' || sec === '09 64' || sec === '09 65' || sec === '09 68') return 'C3020'
  if (sec === '09 51') return 'C3030'
  if (div === '09') return 'C3010'

  if (div === '11') return 'E1090'
  if (sec === '12 35' || sec === '12 36') return 'E2010'
  if (div === '12') return 'E2020'

  if (sec === '22 41' || sec === '22 42') return 'D2010'
  if (sec === '22 13') return 'D2030'
  if (div === '22') return 'D2020'

  if (sec === '23 31' || sec === '23 33' || sec === '23 37') return 'D3040'
  if (sec === '23 09') return 'D3060'
  if (div === '23') return 'D3020'

  if (sec === '26 24' || sec === '26 28') return 'D5010'
  if (sec === '26 31' || sec === '26 32' || div === '48') return 'D5090'
  if (div === '26') return 'D5020'

  // Trade-level fallback if CSI was unknown
  switch (trade) {
    case 'structural':
      return 'B1010'
    case 'plumbing':
      return 'D2020'
    case 'hvac':
      return 'D3040'
    case 'electrical':
      return 'D5020'
    case 'surfaces':
      return 'C3010'
    case 'fenestration':
      return 'B2020'
    case 'fixtures':
      return 'D2010'
    case 'furnishings':
      return 'E2020'
    case 'outdoor':
      return 'G2040'
    default:
      return 'Z1000'
  }
}

type CategoryFallbackEntry = { readonly csi: string; readonly uniFormat: string }

const CATEGORY_FALLBACKS: Readonly<Record<string, CategoryFallbackEntry>> = {
  // Structural
  'structural::framing lumber': { csi: '06 11 00', uniFormat: 'B1010' },
  'structural::engineered wood & steel beams': { csi: '06 17 00', uniFormat: 'B1010' },
  'structural::columns & concrete footings': { csi: '03 30 00', uniFormat: 'A1010' },
  'structural::connectors & fasteners': { csi: '06 05 23', uniFormat: 'B1010' },
  'structural::fire blocking & draftstopping': { csi: '07 84 00', uniFormat: 'C1010' },
  'structural::deep foundation caissons': { csi: '31 63 29', uniFormat: 'A1020' },
  'structural::deep foundation concrete': { csi: '03 30 00', uniFormat: 'A1020' },
  'structural::deep foundation rebar': { csi: '03 21 00', uniFormat: 'A1020' },
  'structural::special inspection': { csi: '01 45 29', uniFormat: 'A1020' },

  // Electrical
  'electrical::panels-gear': { csi: '26 24 16', uniFormat: 'D5010' },
  'electrical::breakers': { csi: '26 28 16', uniFormat: 'D5010' },
  'electrical::solar-backup': { csi: '26 31 00', uniFormat: 'D5090' },
  'electrical::outlet-boxes': { csi: '26 05 33', uniFormat: 'D5020' },
  'electrical::wiring-devices': { csi: '26 27 26', uniFormat: 'D5020' },
  'electrical::light-fixtures': { csi: '26 51 00', uniFormat: 'D5020' },
  'electrical::conduit-fittings': { csi: '26 05 33', uniFormat: 'D5020' },
  'electrical::wire-cable': { csi: '26 05 19', uniFormat: 'D5020' },
  'electrical::consumables': { csi: '26 05 00', uniFormat: 'D5020' },

  // Plumbing
  'plumbing::equipment': { csi: '22 34 00', uniFormat: 'D2020' },
  'plumbing::manifolds': { csi: '22 11 16', uniFormat: 'D2020' },
  'plumbing::fixtures': { csi: '22 41 00', uniFormat: 'D2010' },
  'plumbing::pipe & tubing': { csi: '22 11 16', uniFormat: 'D2020' },
  'plumbing::fittings & accessories': { csi: '22 11 19', uniFormat: 'D2020' },

  // HVAC
  'hvac::equipment': { csi: '23 81 00', uniFormat: 'D3020' },
  'hvac::plenums': { csi: '23 31 13', uniFormat: 'D3040' },
  'hvac::ductwork & linesets': { csi: '23 31 00', uniFormat: 'D3040' },
  'hvac::terminals & controls': { csi: '23 37 13', uniFormat: 'D3040' },
  'hvac::fittings & accessories': { csi: '23 33 00', uniFormat: 'D3040' },
  'hvac::iecc insulation': { csi: '07 21 00', uniFormat: 'B2010' },

  // Surfaces (15 domains)
  'surfaces::roofing': { csi: '07 31 00', uniFormat: 'B3010' },
  'surfaces::sheathing': { csi: '06 16 00', uniFormat: 'B2010' },
  'surfaces::siding': { csi: '07 46 00', uniFormat: 'B2010' },
  'surfaces::stucco': { csi: '09 24 00', uniFormat: 'B2010' },
  'surfaces::plaster': { csi: '09 24 00', uniFormat: 'C3010' },
  'surfaces::stone-veneer': { csi: '04 21 13', uniFormat: 'B2010' },
  'surfaces::stone-slab': { csi: '12 36 00', uniFormat: 'E2010' },
  'surfaces::stone': { csi: '04 21 13', uniFormat: 'B2010' },
  'surfaces::insulation': { csi: '07 21 00', uniFormat: 'B2010' },
  'surfaces::drywall': { csi: '09 29 00', uniFormat: 'C3010' },
  'surfaces::wall-paneling': { csi: '06 42 00', uniFormat: 'C3010' },
  'surfaces::paint': { csi: '09 91 00', uniFormat: 'C3010' },
  'surfaces::flooring': { csi: '09 64 00', uniFormat: 'C3020' },
  'surfaces::tile': { csi: '09 30 00', uniFormat: 'C3020' },
  'surfaces::tiling': { csi: '09 30 00', uniFormat: 'C3020' },
  'surfaces::ceiling': { csi: '09 51 00', uniFormat: 'C3030' },
  'surfaces::countertops': { csi: '12 36 00', uniFormat: 'E2010' },
  'surfaces::trim': { csi: '06 22 00', uniFormat: 'C3010' },
  'surfaces::waterproofing': { csi: '07 13 00', uniFormat: 'B2010' },
  'surfaces::decking': { csi: '06 15 00', uniFormat: 'G2040' },
  'outdoor::decking': { csi: '06 15 00', uniFormat: 'G2040' },
  'surfaces::site-grade': { csi: '31 22 00', uniFormat: 'G2050' },
  'outdoor::site-grade': { csi: '31 22 00', uniFormat: 'G2050' },
  'surfaces::paving': { csi: '32 13 13', uniFormat: 'G2030' },

  // Furnishings & Fenestration & Fixtures & Outdoor fallbacks
  'furnishings::seating': { csi: '12 51 00', uniFormat: 'E2020' },
  'furnishings::bedroom': { csi: '12 51 00', uniFormat: 'E2020' },
  'furnishings::dining': { csi: '12 51 00', uniFormat: 'E2020' },
  'furnishings::storage': { csi: '12 35 00', uniFormat: 'E2010' },
  'furnishings::electronics': { csi: '11 52 00', uniFormat: 'E1090' },
  'furnishings::botanicals': { csi: '12 93 00', uniFormat: 'E2020' },
  'fenestration::windows': { csi: '08 52 13', uniFormat: 'B2020' },
  'fenestration::doors': { csi: '08 14 00', uniFormat: 'B2030' },
  'fixtures::appliances': { csi: '11 31 00', uniFormat: 'E1090' },
  'outdoor::fencing': { csi: '32 31 29', uniFormat: 'G2040' },
}

const TRADE_DEFAULT_CSI: Readonly<Record<BomTradeId, CategoryFallbackEntry>> = {
  structural: { csi: '06 11 00', uniFormat: 'B1010' },
  plumbing: { csi: '22 11 00', uniFormat: 'D2020' },
  hvac: { csi: '23 31 00', uniFormat: 'D3040' },
  electrical: { csi: '26 05 00', uniFormat: 'D5020' },
  surfaces: { csi: '09 00 00', uniFormat: 'C3010' },
  fenestration: { csi: '08 52 00', uniFormat: 'B2020' },
  fixtures: { csi: '22 41 00', uniFormat: 'D2010' },
  furnishings: { csi: '12 51 00', uniFormat: 'E2020' },
  outdoor: { csi: '32 00 00', uniFormat: 'G2040' },
}

export function resolveClassification(input: {
  readonly trade: BomTradeId
  readonly category: string
  readonly csiMasterFormat?: string
  readonly uniFormat?: string
  readonly retailCategory?: string
}): { readonly classification: BomClassification; readonly usedFallback: boolean } {
  const explicitCsi = normalizeCsiMasterFormat(input.csiMasterFormat)
  const rawCat = typeof input.category === 'string' ? input.category.trim() : ''
  const key = `${input.trade}::${rawCat.toLowerCase()}`
  const catFallback = Object.prototype.hasOwnProperty.call(CATEGORY_FALLBACKS, key)
    ? CATEGORY_FALLBACKS[key]!
    : undefined
  const hasKnownTrade = Object.prototype.hasOwnProperty.call(TRADE_DEFAULT_CSI, input.trade)
  const tradeFallback = hasKnownTrade
    ? TRADE_DEFAULT_CSI[input.trade]
    : { csi: '00 00 00', uniFormat: 'Z1000' }
  const tradeLabel = Object.prototype.hasOwnProperty.call(BOM_TRADE_LABELS, input.trade)
    ? BOM_TRADE_LABELS[input.trade]
    : 'General'

  let usedFallback = false
  let csiNorm = explicitCsi
  if (!explicitCsi.wasValid) {
    if (catFallback) {
      csiNorm = normalizeCsiMasterFormat(catFallback.csi)
    } else {
      csiNorm = normalizeCsiMasterFormat(tradeFallback.csi)
      usedFallback = true
    }
  }

  const uniFormatRaw = typeof input.uniFormat === 'string' ? input.uniFormat.trim().toUpperCase() : ''
  const uniFormat =
    uniFormatRaw && Object.prototype.hasOwnProperty.call(UNIFORMAT_TITLES, uniFormatRaw)
      ? uniFormatRaw
      : explicitCsi.wasValid
        ? inferUniFormatFromCsi(csiNorm.csiMasterFormat, input.trade)
        : (catFallback?.uniFormat ?? tradeFallback.uniFormat)

  return {
    classification: {
      csiMasterFormat: csiNorm.csiMasterFormat,
      csiDivision: csiNorm.csiDivision,
      csiDivisionTitle: csiNorm.csiDivisionTitle,
      uniFormat,
      trade: input.trade,
      category: rawCat || tradeLabel,
      ...(input.retailCategory ? { retailCategory: input.retailCategory.trim() } : {}),
    },
    usedFallback,
  }
}

export function normalizeBomUnit(
  raw: string,
  explicitLabel?: string,
): { readonly unit: BomUnit; readonly unitLabel?: string } {
  const cleaned = String(raw ?? 'ea').trim()
  const lower = cleaned.toLowerCase()
  const label = explicitLabel?.trim()

  const mapExact: Readonly<Record<string, BomUnit>> = {
    ea: 'ea',
    each: 'ea',
    pc: 'ea',
    pcs: 'ea',
    piece: 'ea',
    unit: 'ea',
    lf: 'lf',
    ft: 'lf',
    'lin ft': 'lf',
    'linear ft': 'lf',
    sf: 'sf',
    sqft: 'sf',
    'sq ft': 'sf',
    'sq.ft.': 'sf',
    'sq. ft.': 'sf',
    'square ft': 'sf',
    sy: 'sy',
    sqyd: 'sy',
    'sq yd': 'sy',
    'sq. yd.': 'sy',
    'sq.yd.': 'sy',
    cy: 'cy',
    cuyd: 'cy',
    'cu yd': 'cy',
    'cu. yd.': 'cy',
    'cu.yd.': 'cy',
    cf: 'cf',
    cuft: 'cf',
    'cu ft': 'cf',
    'cu. ft.': 'cf',
    'cu.ft.': 'cf',
    'cubic ft': 'cf',
    lb: 'lb',
    lbs: 'lb',
    gal: 'gal',
    gallon: 'gal',
    gallons: 'gal',
    box: 'box',
    boxes: 'box',
    carton: 'box',
    bag: 'bag',
    bags: 'bag',
    roll: 'roll',
    rolls: 'roll',
    stick: 'stick',
    sticks: 'stick',
    sheet: 'sheet',
    sheets: 'sheet',
    panel: 'panel',
    panels: 'panel',
    bundle: 'bundle',
    bundles: 'bundle',
    sq: 'sq',
    square: 'sq',
    squares: 'sq',
    coil: 'coil',
    coils: 'coil',
    ls: 'ls',
    'lump sum': 'ls',
    hr: 'hr',
    hrs: 'hr',
    hour: 'hr',
    hours: 'hr',
  }

  if (Object.prototype.hasOwnProperty.call(mapExact, lower)) {
    const unit = mapExact[lower]!
    const outLabel = label || (lower !== unit && cleaned.length > 0 && cleaned.toLowerCase() !== 'pc' ? cleaned : undefined)
    return outLabel ? { unit, unitLabel: outLabel } : { unit }
  }

  // Stock-sized compound units from MEP plugins (e.g., "stick (10ft)", "25 ft coil", "100 ft roll", "5 ft section")
  if (/\bcoil\b/.test(lower)) return { unit: 'coil', unitLabel: label || cleaned }
  if (/\broll\b/.test(lower)) return { unit: 'roll', unitLabel: label || cleaned }
  if (/\b(?:stick|section|joint)\b/.test(lower) || /\b\d+\s*(?:ft|')?\s*pipe\b/.test(lower)) {
    return { unit: 'stick', unitLabel: label || cleaned }
  }
  if (/\bbag\b/.test(lower)) return { unit: 'bag', unitLabel: label || cleaned }
  if (/\b(?:box|carton|case)\b/.test(lower)) return { unit: 'box', unitLabel: label || cleaned }
  if (/\bsheet\b/.test(lower) || (/\bboard\b/.test(lower) && !/\b(?:lf|ft|baseboard|panelboard)\b/.test(lower))) {
    return { unit: 'sheet', unitLabel: label || cleaned }
  }
  if (/\bbundle\b/.test(lower)) return { unit: 'bundle', unitLabel: label || cleaned }
  if (/\bpanel\b/.test(lower) && !/\bpanelboard\b/.test(lower)) return { unit: 'panel', unitLabel: label || cleaned }
  if (/\bgal(?:lon)?s?\b/.test(lower) || lower.includes('/gal')) return { unit: 'gal', unitLabel: label || cleaned }
  if (lower.includes('cu ft') || lower.includes('cu. ft') || lower.includes('cuft') || lower.includes('cubic ft')) {
    return { unit: 'cf', unitLabel: label || cleaned }
  }
  if (lower.includes('sq ft') || lower.includes('sq. ft') || lower.includes('sqft') || lower.includes('square ft')) {
    return { unit: 'sf', unitLabel: label || cleaned }
  }
  if (lower.includes('cu yd') || lower.includes('cu. yd') || lower.includes('cuyd')) {
    return { unit: 'cy', unitLabel: label || cleaned }
  }
  if (lower.includes('sq yd') || lower.includes('sq. yd') || lower.includes('sqyd')) {
    return { unit: 'sy', unitLabel: label || cleaned }
  }
  if (/\blbs?\b/.test(lower)) return { unit: 'lb', unitLabel: label || cleaned }
  if (/\b(?:lf|ft)\b/.test(lower)) return { unit: 'lf', unitLabel: label || cleaned }

  const fallbackLabel = label || (cleaned || undefined)
  return fallbackLabel ? { unit: 'ea', unitLabel: fallbackLabel } : { unit: 'ea' }
}
