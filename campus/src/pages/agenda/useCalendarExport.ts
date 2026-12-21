import type { ComputedRef, Ref } from 'vue'
import type { AgendaBook, AgendaRow } from './local'
import { computed, ref } from 'vue'
import { createCopyAction } from '../../utils/clipboard'
import { addAgendaToPhoneCalendar, CalendarPermissionError, calendarStart, CalendarWriteError, ExpiredCalendarAlarm, openCalendarSettings, receiptStamp } from './local'

interface CalendarExportContext {
  scope: ComputedRef<string>
  viewReady: ComputedRef<boolean>
  book: Ref<AgendaBook>
  daysRows: ComputedRef<AgendaRow[]>
  note: Ref<string>
  noteRowId: Ref<string>
  openActionsId: Ref<string>
  setDate: (date: string) => void
  recheckActivity: (id: string, current: () => boolean) => Promise<AgendaRow | null | undefined>
}

export function useCalendarExport(context: CalendarExportContext) {
  const { scope, viewReady, book, daysRows, note, noteRowId, openActionsId, setDate, recheckActivity } = context
  const calendarPermission = ref<CalendarPermissionError>()
  const copy = createCopyAction()
  const failed = ref<{ id: string, stamp: string, message: string, alarm: string }>()
  const copyableId = computed(() => {
    const item = failed.value
    if (!item || !viewReady.value || item.message !== note.value || item.id !== noteRowId.value)
      return ''
    const row = daysRows.value.find(row => row.id === item.id)
    return row && !row.done && !row.demo && row.exportable !== false && receiptStamp(row) === item.stamp ? item.id : ''
  })
  const exportId = ref('')
  const exporting = ref(false)
  const leadIndex = ref(1)
  const leadLabels = ['不提醒', '开始时', '提前 10 分钟', '提前 30 分钟', '提前 1 天']
  const leadMinutes = [-1, 0, 10, 30, 1440]
  const allDayLabels = ['不提醒', '当天 00:00', '前一天 09:00']
  const allDayMinutes = [-1, 0, 900]
  let exportRevision = 0

  function clearExport() {
    exportRevision++
    failed.value = undefined
    calendarPermission.value = undefined
    exportId.value = ''
    exporting.value = false
  }

  function selectExport(row: AgendaRow) {
    if (exporting.value)
      return
    openActionsId.value = ''
    noteRowId.value = row.id
    exportId.value = row.id
    failed.value = undefined
    leadIndex.value = !row.time ? 0 : calendarStart(row) - Date.now() > 600000 ? 2 : 1
    note.value = ''
    calendarPermission.value = undefined
  }

  function openCalendarPermissionSettings() {
    const permission = calendarPermission.value
    if (!permission?.settings || permission.message !== note.value)
      return
    openCalendarSettings(permission.settings, () => {
      if (calendarPermission.value === permission && note.value === permission.message) {
        calendarPermission.value = undefined
        note.value = `无法直接打开设置。${permission.message}`
      }
    })
  }

  async function confirmActivityForExport(row: AgendaRow, current: () => boolean) {
    const latest = await recheckActivity(row.id.slice(9), current)
    if (!current() || latest === undefined)
      return false
    if (!latest) {
      note.value = '活动已失效。'
      return false
    }
    if (receiptStamp(latest) !== receiptStamp(row)) {
      setDate(latest.date)
      noteRowId.value = row.id
      note.value = '活动安排已更新，请核对后添加提醒。'
      return false
    }
    return true
  }

  async function copyCalendarDetails(row: AgendaRow) {
    const failure = failed.value
    if (!failure || row.id !== copyableId.value || receiptStamp(row) !== failure.stamp)
      return
    const current = () => failed.value === failure && viewReady.value && noteRowId.value === row.id && failure.message === note.value
    const time = row.time ? [row.time, row.end].filter(Boolean).join('–') : '全天'
    const text = [row.title, `${row.date} ${time}`, row.place, `提醒：${failure.alarm}`].filter(Boolean).join('\n')
    await copy(row.id.startsWith('activity:')
      ? async () => await confirmActivityForExport(row, current) && copyableId.value === row.id ? text : undefined
      : text, current)
  }

  async function exportRow(row: AgendaRow) {
    const key = scope.value
    const revision = exportRevision
    const sameAccount = () => key === scope.value
    const currentView = () => sameAccount() && revision === exportRevision && viewReady.value
    const currentRequest = () => currentView() && exportId.value === row.id
    const stillListed = () => daysRows.value.some(item => item.id === row.id && receiptStamp(item) === receiptStamp(row))
    if (exporting.value || !key || !currentRequest() || !stillListed())
      return
    const index = leadIndex.value
    const minutes = (row.time ? leadMinutes : allDayMinutes)[index]!
    let closeSelection = true
    exporting.value = true
    try {
      if (row.id.startsWith('activity:') && !await confirmActivityForExport(row, currentRequest))
        return
      if (!currentRequest() || !stillListed())
        return
      const result = await addAgendaToPhoneCalendar(key, row, minutes, sameAccount)
      if (result.book && sameAccount() && viewReady.value)
        book.value = result.book
      if (currentRequest()) {
        closeSelection = result.state !== 'busy'
        note.value = {
          already: '已添加过。请到系统日历查看或修改提醒。',
          busy: '正在等待手机日历确认，请稍后再试。',
          saved: '已添加到手机日历。提醒受系统日历设置控制。',
          unrecorded: '已写入手机日历，本机回执未能保存。请到系统日历核对，避免重复添加。',
        }[result.state]
      }
    }
    catch (error) {
      if (currentRequest()) {
        note.value = error instanceof Error ? error.message : '请检查手机日历后重试。'
        calendarPermission.value = error instanceof CalendarPermissionError ? error : undefined
        if (error instanceof ExpiredCalendarAlarm) {
          leadIndex.value = 1
          closeSelection = false
        }
        if (error instanceof CalendarWriteError) {
          failed.value = { id: row.id, stamp: receiptStamp(row), message: error.message, alarm: (row.time ? leadLabels : allDayLabels)[index]! }
        }
      }
    }
    finally {
      if (currentView()) {
        exporting.value = false
        if (closeSelection && exportId.value === row.id)
          exportId.value = ''
      }
    }
  }

  return {
    exportId,
    exporting,
    leadIndex,
    leadLabels,
    allDayLabels,
    calendarPermission,
    copyableId,
    copyCalendarDetails,
    clearExport,
    selectExport,
    exportRow,
    openCalendarPermissionSettings,
  }
}
