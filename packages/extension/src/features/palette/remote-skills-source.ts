/**
 * M34 (milestones/M34.md) — the remote skills.sh search source, extracted
 * from providers.ts (the M34 module budget pins every palette module under
 * 400 lines; the M16 picker additions tipped it over). Same epoch-tagged
 * provider contract: each call increments the epoch and the answer carries
 * the epoch it belongs to.
 */
import { rpc } from '@vexel/protocol'
import type { RemoteSkill } from '../palette-ui.ts'

export type RemoteSearchResult = { ok: boolean; skills: RemoteSkill[] }

export interface RemoteSkillsSource {
  search(query: string): {
    epoch: number
    result: Promise<{ epoch: number; result: RemoteSearchResult }>
  }
  isCurrent(epoch: number): boolean
}

export function createRemoteSkillsSource(): RemoteSkillsSource {
  let epoch = 0
  return {
    search(query: string) {
      const mine = ++epoch
      return {
        epoch: mine,
        result: rpc('skills.search', { query }).then((res) => {
          const skills =
            res.ok && Array.isArray(res.value?.skills) ? (res.value.skills as RemoteSkill[]) : []
          return { epoch: mine, result: { ok: res.ok, skills } }
        }),
      }
    },
    isCurrent: (e) => e === epoch,
  }
}
