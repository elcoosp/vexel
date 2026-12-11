/**
 * tutorial-steps — the M194 TYPE contract referenced by the storage seam.
 *
 * ROADMAP §14: "[M194] Education: interactive tutorials and workflow
 * cookbook — OPS, M, Depends on M175, M95." The milestone itself is NOT
 * built yet; this module carries only the TutorialProgressV1 storage
 * contract that packages/extension/src/storage/namespaces.ts imports (the
 * versioned progress envelope shape the persistence layer reserves), so
 * the storage schema and the future tutorial machine share one type. The
 * machine (known tutorials, step ids, the cookbook) lands with M194.
 */

/**
 * The versioned tutorial-progress envelope persisted under the storage
 * inventory: per-tutorial progress with the completed step ids and the
 * last-activity stamp. Shape-only for now — no behavior ships before M194.
 */
export interface TutorialProgressV1 {
  version: number
  tutorials: Record<string, { completedSteps: readonly string[]; updatedAtMs: number }>
}
