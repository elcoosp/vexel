/**
 * M34/M23 — the palette's review-dialog runner (the M23 trust surface).
 *
 * The ONLY path that stamps a receipt's reviewedAt (trust) or trashes the
 * skill (reject). The update flow shows the pinned-to-latest diff first;
 * applying is a separate click and re-quarantines.
 */
import { rpc } from '@vexel/protocol'
import { t } from '@lingui/core/macro'
import type { NotifyFn } from '../notify.ts'
import { showSkillReviewDialog } from '../skill-review.ts'
import type { SkillReviewModel } from '../skill-review.ts'
import type { PaletteMachine } from './machine.ts'

export interface ReviewRunnerDeps {
  machine: PaletteMachine
  notify: NotifyFn
}

export function createReviewRunner(deps: ReviewRunnerDeps) {
  const { machine, notify } = deps
  const dispatch = machine.dispatch.bind(machine)

  function openSkillReview(model: SkillReviewModel): void {
    void showSkillReviewDialog({
      model,
      onUpdateCheck: async () => {
        const rpcRes = await rpc('skills.updateCheck', { id: model.id, dir: undefined })
        if (!rpcRes.ok) throw new Error(rpcRes.error.message || 'update check failed')
        return {
          diff: rpcRes.value.diff ?? '',
          upToDate: rpcRes.value.upToDate === true,
        }
      },
      onApplyUpdate: async () => {
        const rpcRes = await rpc('skills.update', { id: model.id, dir: undefined })
        if (!rpcRes.ok) throw new Error(rpcRes.error.message || 'update failed')
        notify({ title: t`Skill updated — quarantined until re-review`, kind: 'info' })
        dispatch({ type: 'retryRequested' })
        return true
      },
    }).then((choice) => {
      if (choice === 'cancel') return
      void rpc('skills.review', { id: model.id, dir: undefined, decision: choice }).then(
        (rpcRes) => {
          if (!rpcRes.ok) {
            notify({ title: rpcRes.error.message || t`Review failed`, kind: 'error' })
            return
          }
          notify({
            title:
              choice === 'trust'
                ? t`✓ Skill "${model.name}" trusted and enabled`
                : t`Skill "${model.name}" rejected and moved to trash`,
            kind: choice === 'trust' ? 'success' : 'info',
          })
          dispatch({ type: 'retryRequested' })
        }
      )
    })
  }

  return { openSkillReview }
}
