/**
 * Layer 3 — Single-Source Declarative Building & MEP Code Rule Engine (`@kruschdev/pascal-mep-kernel/rules`).
 *
 * Expresses NEC / IRC / IPC / IMC spatial & topological constraints once as typed data so
 * placement/routing generators and post-hoc compliance auditors read the exact same rule table
 * (`INV-MEP-08`).
 */

export type * from './schema'
export type { CandidateCheckResult, CandidateEvaluationResult } from './schema'

export {
  effectivePlacementThreshold,
  evaluatePlacementCandidate,
  filterLegalCandidates,
  evaluateDeclarativeRules,
  validateRuleTable,
} from './evaluator'
