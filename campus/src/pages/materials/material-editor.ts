import type { Ref } from 'vue'
import type { CampusMaterial, MaterialInput, MaterialKind } from '../../types/materials'
import type { NearbyCategory, NearbyEvidence, NearbyPlace } from '../../types/nearby'
import type { CampusService, ServiceImageKey, ServiceSection } from '../../types/services'
import type { StudentAffair } from '../../types/student-affairs'
import type { MaterialProposal } from './proposals'
import type { ShopDraft } from './shop-drafts'
import { computed, reactive, ref } from 'vue'
import { SERVICE_CATEGORIES } from '../../data/services'
import { AFFAIR_CATEGORIES } from '../../data/student-affairs'
import { campusMaterialDay, materialEffectiveDates } from '../../repositories/materials/availability'
import { materialTitle, NEARBY_CATEGORIES, NEARBY_EVIDENCE } from '../../utils/nearby'
import { formatOpeningRules, serviceOpeningFields } from './form'

export function blankForm() {
  return {
    reviewPilot: '',
    aliases: '',
    suitableFor: '',
    reason: '',
    departurePoint: '',
    outbound: '',
    returnTrip: '',
    travelTime: '',
    budget: '',
    limitations: '',
    evidence: 'public-source' as NearbyEvidence,
    locationVerified: false,
    latitude: '',
    longitude: '',
    title: '',
    categoryLabel: '',
    summary: '',
    applicableTo: '',
    source: '',
    effectiveFrom: '',
    effectiveThrough: '',
    verifiedAt: '',
    collectedAt: '',
    dataStatus: 'collected' as 'collected' | 'verified',
    location: '',
    contact: '',
    notes: '',
    opening: '',
    openingText: '',
    publisher: '',
    originalText: '',
    startAt: '',
    deadline: '',
    periodText: '',
    requirements: '',
    materials: '',
    process: '',
    benefit: '',
    amount: '',
    sourceUrl: '',
    academicYear: '',
    term: '',
    versionLabel: '',
    longTerm: false,
  }
}

const list = (value: string) => value.split('\n').map(item => item.trim()).filter(Boolean)

interface PublicationOptions {
  draft?: ShopDraft
  proposal?: ShopDraft['proposal']
  hasPhotos: boolean
  publishPhotos?: boolean
  workshop: boolean
}

export function useMaterialEditor(busy: Ref<boolean>) {
  const selected = ref<CampusMaterial>()
  const group = ref({ details: false, hours: false, route: false, notes: false, publish: false })
  const kind = ref<MaterialKind>('service')
  const category = ref('living')
  const categories = computed(() => kind.value === 'service' ? SERVICE_CATEGORIES : kind.value === 'affair' ? AFFAIR_CATEGORIES : NEARBY_CATEGORIES)
  const evidenceOptions = Object.entries(NEARBY_EVIDENCE).map(([value, label]) => ({ value, label }))
  const sections = ref<ServiceSection[]>([])
  const form = reactive(blankForm())
  const scheduling = computed(() => form.effectiveFrom > campusMaterialDay())

  function resetFields() {
    group.value = { details: false, hours: false, route: false, notes: false, publish: false }
    selected.value = undefined
    category.value = kind.value === 'service' ? 'living' : kind.value === 'affair' ? 'other' : 'weekend'
    sections.value = []
    Object.assign(form, blankForm())
  }

  function loadFields(entry: CampusMaterial) {
    selected.value = entry
    kind.value = entry.kind
    category.value = entry.content.category
    const c = entry.content
    Object.assign(form, {
      title: materialTitle(entry),
      categoryLabel: entry.kind === 'affair' ? '' : entry.content.categoryLabel || '',
      summary: c.summary || '',
      applicableTo: entry.applicableTo || '',
      source: c.source || '',
      effectiveFrom: entry.effectiveFrom || '',
      effectiveThrough: entry.effectiveThrough || '',
      verifiedAt: c.verifiedAt || '',
      location: c.location || '',
      notes: c.notes || '',
    })
    if (entry.kind === 'service') {
      Object.assign(form, {
        contact: entry.content.phone || '',
        opening: formatOpeningRules(entry.content.openingHours),
        openingText: entry.content.openingText || '',
        collectedAt: entry.content.collectedAt || '',
        dataStatus: entry.content.dataStatus === 'verified' ? 'verified' : 'collected',
        aliases: (entry.content.aliases || []).join('\n'),
      })
      sections.value = (entry.content.sections || []).map(section => ({ ...section, images: [...(section.images || [])] }))
    }
    else if (entry.kind === 'nearby') {
      const place = entry.content
      Object.assign(form, {
        reviewPilot: place.reviewPilot || '',
        aliases: (place.aliases || []).join('\n'),
        suitableFor: place.suitableFor || '',
        reason: place.reason || '',
        departurePoint: place.departurePoint || '',
        outbound: place.outbound || '',
        returnTrip: place.returnTrip || '',
        travelTime: place.travelTime || '',
        budget: place.budget || '',
        limitations: place.limitations || '',
        evidence: place.evidence,
        locationVerified: place.locationVerified,
        latitude: place.coordinates ? String(place.coordinates.latitude) : '',
        longitude: place.coordinates ? String(place.coordinates.longitude) : '',
        sourceUrl: place.sourceUrl || '',
      })
      sections.value = (place.sections || []).map(section => ({ ...section }))
    }
    else {
      const a = entry.content
      Object.assign(form, {
        contact: a.contact || '',
        publisher: a.publisher || '',
        originalText: a.originalText || '',
        aliases: (a.aliases || []).join('\n'),
        startAt: a.startAt || '',
        deadline: a.deadline || '',
        periodText: a.periodText || '',
        requirements: (a.requirements || []).join('\n'),
        materials: (a.materials || []).join('\n'),
        process: (a.process || []).join('\n'),
        benefit: a.benefit || '',
        amount: a.amount || '',
        sourceUrl: a.sourceUrl || '',
        academicYear: a.academicYear || '',
        term: a.term || '',
        versionLabel: a.versionLabel || '',
        longTerm: a.status === 'long-term',
      })
    }
  }

  function prefillProposal(proposal: MaterialProposal) {
    form.title = proposal.title
    form.sourceUrl = proposal.sourceUrl
    if (proposal.kind !== 'affair') {
      form.source = proposal.sourceUrl
      form.dataStatus = 'verified'
      group.value.publish = true
      const details = proposal.placeDetails
      if (details) {
        form.location = details.location || ''
        group.value.details = !!(form.location || details.description || details.highlights)
        if (details.description) {
          if (details.description.length <= 600) {
            form.summary = details.description
          }
          else {
            sections.value.push({ title: '详细介绍', text: details.description })
          }
        }
        if (proposal.kind === 'service') {
          form.openingText = details.hours || ''
          group.value.hours = !!form.openingText
          if (details.usage)
            sections.value.push({ title: '怎么办理', text: details.usage })
        }
        else {
          form.reason = details.highlights || ''
          form.budget = details.budget || ''
          group.value.route = !!(form.location || form.budget)
        }
        group.value.notes = sections.value.length > 0
      }
    }
  }

  function addSection() {
    if (!busy.value && sections.value.length < 8)
      sections.value.push({ title: '', text: '', images: [] })
  }

  function moveSection(index: number, offset: number) {
    const target = index + offset
    if (busy.value || target < 0 || target >= sections.value.length)
      return
    const [section] = sections.value.splice(index, 1)
    if (section)
      sections.value.splice(target, 0, section)
  }

  function toggleImage(section: ServiceSection, key: ServiceImageKey) {
    if (busy.value)
      return
    const current = section.images || []
    section.images = current.includes(key) ? current.filter(image => image !== key) : [...current, key]
  }

  function chooseCategory(event: { detail: { value: string | number } }) {
    category.value = categories.value[Number(event.detail.value)]?.value || category.value
  }

  function chooseEvidence(event: { detail: { value: string | number } }) {
    form.evidence = (evidenceOptions[Number(event.detail.value)]?.value || 'public-source') as NearbyEvidence
  }

  function publicationDates() {
    if (!form.title.trim())
      throw new Error('请填写名称。')
    if (!form.source.trim()) {
      group.value.publish = true
      throw new Error('公开发布需要填写资料来源。')
    }
    if (kind.value !== 'service' && !form.verifiedAt.trim()) {
      group.value.publish = true
      throw new Error('公开发布需要填写实际核实日期。')
    }
    if (kind.value === 'service')
      group.value.publish = true
    if (kind.value === 'service' && form.dataStatus === 'collected' && !form.collectedAt.trim())
      throw new Error('作者整理资料请填写资料整理日期，不需要猜测实际核实日期。')
    if (kind.value === 'service' && form.dataStatus === 'verified' && !form.verifiedAt.trim())
      throw new Error('已核实资料请填写真实核实日期；尚未确认可选择作者整理。')
    if (form.effectiveFrom || form.effectiveThrough || selected.value?.effectiveFrom || selected.value?.effectiveThrough) {
      group.value.publish = true
      if (kind.value === 'affair')
        group.value.details = true
    }
    return materialEffectiveDates(form.effectiveFrom, form.effectiveThrough)
  }

  // Keep the serialized field order stable for retries of earlier saved drafts.
  function publicationInput(dates: ReturnType<typeof publicationDates>, options: PublicationOptions): MaterialInput {
    const { draft, proposal, hasPhotos, publishPhotos, workshop } = options
    const serviceAliases = list(form.aliases)
    const usedSections = sections.value.filter(section => section.title.trim() || section.text.trim() || section.images?.length)
    for (const section of usedSections) {
      if (!section.title.trim() || !section.text.trim()) {
        group.value.notes = true
        throw new Error('已填写的自定义段落需要标题和内容。')
      }
    }
    const extra = {
      categoryLabel: form.categoryLabel.trim() || undefined,
      sections: usedSections.length ? usedSections.map(section => ({ title: section.title, text: section.text, images: section.images?.length ? [...section.images] : undefined })) : undefined,
    }
    const common = {
      id: draft?.materialId || selected.value?.id || '',
      summary: form.summary,
      source: form.source,
      verifiedAt: form.verifiedAt,
      notes: form.notes,
      location: form.location,
    }
    let coordinates: NearbyPlace['coordinates']
    if (kind.value === 'nearby' && (form.latitude || form.longitude)) {
      if (!form.latitude.trim() || !form.longitude.trim() || !Number.isFinite(Number(form.latitude)) || !Number.isFinite(Number(form.longitude)))
        throw new Error('导航坐标需同时填写有效纬度、经度；没有可靠坐标时请都留空。')
      coordinates = { latitude: Number(form.latitude), longitude: Number(form.longitude), system: 'gcj02' }
    }
    const content = kind.value === 'service'
      ? {
          ...common,
          name: form.title,
          category: category.value,
          dataStatus: form.dataStatus,
          collectedAt: form.collectedAt || undefined,
          phone: form.contact,
          ...serviceOpeningFields(form.openingText, form.opening),
          aliases: serviceAliases.length ? serviceAliases : undefined,
          ...extra,
        } as CampusService
      : kind.value === 'nearby'
        ? {
            ...common,
            ...extra,
            name: form.title,
            category: category.value as NearbyCategory,
            reviewPilot: workshop && form.reviewPilot === 'local-demo' ? 'local-demo' : undefined,
            aliases: list(form.aliases),
            suitableFor: form.suitableFor,
            reason: form.reason,
            departurePoint: form.departurePoint,
            outbound: form.outbound,
            returnTrip: form.returnTrip,
            travelTime: form.travelTime,
            budget: form.budget,
            limitations: form.limitations,
            evidence: form.evidence,
            sourceUrl: form.sourceUrl,
            locationVerified: form.locationVerified,
            coordinates,
          } as NearbyPlace
        : {
            ...common,
            title: form.title,
            publisher: form.publisher.trim() || undefined,
            originalText: form.originalText.trim() || undefined,
            aliases: serviceAliases.length ? serviceAliases : undefined,
            category: category.value,
            verificationStatus: 'verified',
            applicableTo: form.applicableTo,
            contact: form.contact,
            startAt: form.startAt || undefined,
            deadline: form.deadline || undefined,
            status: form.longTerm ? 'long-term' : undefined,
            periodText: form.periodText,
            requirements: list(form.requirements),
            materials: list(form.materials),
            process: list(form.process),
            benefit: form.benefit,
            amount: form.amount,
            sourceUrl: form.sourceUrl,
            academicYear: form.academicYear,
            term: form.term,
            versionLabel: form.versionLabel,
          } as StudentAffair
    return {
      kind: kind.value,
      applicableTo: form.applicableTo,
      ...((dates.effectiveFrom || dates.effectiveThrough || selected.value?.effectiveFrom || selected.value?.effectiveThrough) && {
        effectiveFrom: dates.effectiveFrom || '',
        effectiveThrough: dates.effectiveThrough || '',
      }),
      content,
      materialId: draft?.materialId || selected.value?.id,
      expectedRevision: draft?.expectedRevision ?? selected.value?.revision,
      ...(proposal && { proposalId: proposal.id, expectedProposalRevision: proposal.revision }),
      ...(proposal && hasPhotos && { publishPlacePhotos: publishPhotos }),
    }
  }

  return {
    selected,
    group,
    kind,
    category,
    categories,
    evidenceOptions,
    sections,
    form,
    scheduling,
    resetFields,
    loadFields,
    prefillProposal,
    addSection,
    moveSection,
    toggleImage,
    chooseCategory,
    chooseEvidence,
    publicationDates,
    publicationInput,
  }
}
