import type { CampusMaterial, MaterialDetail, MaterialFeedback, MaterialInput, MaterialKind, MaterialPage } from '../../types/materials'

export interface MaterialsRepository {
  workshop?: true
  mode: 'local' | 'cloud'
  listPublished: (cursor?: string, kind?: MaterialKind) => Promise<MaterialPage<CampusMaterial>>
  get: (id: string) => Promise<MaterialDetail>
  listManaged: (cursor?: string) => Promise<MaterialPage<CampusMaterial>>
  getCreatedByRequestId: (clientCreationRequestId: string) => Promise<CampusMaterial>
  save: (input: MaterialInput, requestId: string) => Promise<CampusMaterial>
  withdraw: (materialId: string, expectedRevision: number, requestId: string) => Promise<CampusMaterial>
  submitFeedback: (materialId: string, content: string, requestId: string) => Promise<MaterialFeedback>
  listFeedback: (managed: boolean, cursor?: string) => Promise<MaterialPage<MaterialFeedback>>
  resolveFeedback: (feedbackId: string, result: string, expectedRevision: number, requestId: string) => Promise<MaterialFeedback>
}
