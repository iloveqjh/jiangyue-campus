import type { Ref } from 'vue'
import type { InitialServiceResult } from './form'
import { ref } from 'vue'
import { CAMPUS_SERVICE_INPUTS } from '../../data/campus-services'
import { importInitialServices } from './form'

interface ImportContext {
  repository: Parameters<typeof importInitialServices>[0]
  busy: Ref<boolean>
  canManage: Ref<boolean>
  actionMessage: Ref<string>
  currentAdmin: () => () => boolean
  onImported: () => Promise<void>
}

// Do not publish another batch or render progress after an administrator change.
export function useInitialServiceImport(context: ImportContext) {
  const { busy, canManage, actionMessage, currentAdmin, onImported } = context
  const importResults = ref<InitialServiceResult[]>([])

  async function confirmImport() {
    if (busy.value || !canManage.value)
      return
    busy.value = true
    actionMessage.value = ''
    importResults.value = []
    const stillMine = currentAdmin()
    try {
      const result = await importInitialServices(context.repository, CAMPUS_SERVICE_INPUTS, (results) => {
        if (stillMine())
          importResults.value = results
      }, stillMine)
      if (!stillMine())
        return
      importResults.value = result
      const count = (status: InitialServiceResult['status']) => importResults.value.filter(item => item.status === status).length
      actionMessage.value = `首批录入：已发布 ${count('published')} 项，已存在并保留 ${count('existing')} 项，未完成 ${count('failed')} 项。未完成项可稍后重试，已存在资料不会覆盖或重新发布。`
      await onImported()
    }
    catch (cause) {
      if (stillMine())
        actionMessage.value = `首批录入未完成：${cause instanceof Error ? cause.message : '目录读取失败'}。已处理结果见下方，可稍后重试。`
    }
    finally {
      if (stillMine())
        busy.value = false
    }
  }

  return { importResults, confirmImport }
}
