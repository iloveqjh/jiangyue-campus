const { Buffer } = require('node:buffer')
const { fail } = require('./validation')

const materialPlacePhotoCollection = 'materialPlacePhotos'
const prefix = 'data:image/jpeg;base64,'
const maxPhotos = 9
const maxBytes = 72 * 1024
const limits = { maxBytes, maxEdge: 1200, maxPixels: 1200 * 1200, maxDecodeBytes: 16 * 1024 * 1024 }
const draftKey = proposalId => `draft_${proposalId}`
const publishedKey = materialId => `published_${materialId}`

function requirePlacePhotos(enabled) {
  if (enabled !== true)
    fail('FORBIDDEN', '地点照片暂未开放。')
}

function preparePlacePhotos(value, enabled, isPlace) {
  if (value === undefined || (Array.isArray(value) && value.length === 0))
    return []
  requirePlacePhotos(enabled)
  if (!isPlace || !Array.isArray(value) || value.length > maxPhotos)
    fail('INVALID_INPUT', `仅校园服务和江粤周边可附照片，每次最多 ${maxPhotos} 张。`)
  const { sanitizeImage } = require('./media/image-codec')
  return Array.from(value, (input, index) => {
    const label = `第 ${index + 1} 张照片`
    if (typeof input !== 'string' || !input.startsWith(prefix) || input.length > prefix.length + 4 * Math.ceil(maxBytes / 3))
      fail('INVALID_INPUT', `${label}须为 JPEG 格式且不超过 72 KB。`)
    const base64 = input.slice(prefix.length)
    const bytes = Buffer.from(base64, 'base64')
    if (bytes.toString('base64') !== base64)
      fail('INVALID_INPUT', `${label}格式无效，请重新选择。`)
    try {
      const image = sanitizeImage(bytes, { bytes: bytes.length, mime: 'image/jpeg' }, limits)
      return { data: `${prefix}${image.bytes.toString('base64')}`, digest: image.digest }
    }
    catch (error) {
      if (error.code?.startsWith('MEDIA_'))
        fail('INVALID_INPUT', `${label}无法使用或尺寸过大，请重新选择。`)
      throw error
    }
  })
}

function matchesDraft(row, proposal) {
  return row?.proposalId === proposal._id
    && row.kind === proposal.kind
    && row.submitterAccountKey === proposal.submitterAccountKey
    && row.submitterUserId === proposal.submitterUserId
    && Array.isArray(row.photos) && row.photos.length === proposal.placePhotoCount
}

async function storeDraftPlacePhotos(tx, proposal, photos) {
  const key = draftKey(proposal._id)
  await tx.set(materialPlacePhotoCollection, key, {
    _id: key,
    proposalId: proposal._id,
    kind: proposal.kind,
    submitterAccountKey: proposal.submitterAccountKey,
    submitterUserId: proposal.submitterUserId,
    photos: photos.map(photo => photo.data),
  })
}

async function readDraftPlacePhotos(reader, proposal) {
  if (!proposal.placePhotoCount)
    return undefined
  const row = await reader.get(materialPlacePhotoCollection, draftKey(proposal._id))
  return matchesDraft(row, proposal) ? row : undefined
}

async function deleteDraftPlacePhotos(tx, proposal) {
  if (proposal.placePhotoCount)
    await tx.remove(materialPlacePhotoCollection, draftKey(proposal._id))
}

async function publishDraftPlacePhotos(tx, proposal, material) {
  const draft = await readDraftPlacePhotos(tx, proposal)
  if (!draft)
    fail('CONFLICT', '待审照片已变化，请重新核对。')
  const key = publishedKey(material.materialId)
  await tx.set(materialPlacePhotoCollection, key, {
    ...draft,
    _id: key,
    materialId: material.materialId,
    materialRevision: material.materialRevision,
  })
}

async function readPublishedPlacePhotos(reader, material) {
  if (!material.placePhotoCount)
    return undefined
  const row = await reader.get(materialPlacePhotoCollection, publishedKey(material._id))
  if (row?.materialId !== material._id || row.materialRevision !== material.placePhotoRevision || row.kind !== material.kind
    || !Array.isArray(row.photos) || row.photos.length !== material.placePhotoCount) {
    return undefined
  }
  const owner = await reader.get('users', row.submitterAccountKey)
  return owner?.publicUserId === row.submitterUserId && !owner.deletion ? row : undefined
}

async function deletePublishedPlacePhotos(tx, material) {
  if (material.placePhotoCount || material.previousPublic?.placePhotoCount)
    await tx.remove(materialPlacePhotoCollection, publishedKey(material._id))
}

function withoutPhotoReference(material) {
  const { placePhotoCount, placePhotoRevision, ...updated } = material
  return updated
}

async function eraseProposalPlacePhotos(tx, proposal) {
  if (!proposal.placePhotoCount)
    return
  if (proposal.status === 'pending') {
    await deleteDraftPlacePhotos(tx, proposal)
    return
  }
  if (proposal.status !== 'published' || !proposal.materialId)
    return
  const material = await tx.get('materials', proposal.materialId)
  if (!material?.placePhotoCount && !material?.previousPublic?.placePhotoCount)
    return
  const key = publishedKey(material._id)
  const row = await tx.get(materialPlacePhotoCollection, key)
  if (row?.proposalId !== proposal._id || row.submitterUserId !== proposal.submitterUserId || row.submitterAccountKey !== proposal.submitterAccountKey)
    return
  const updated = withoutPhotoReference(material)
  if (updated.previousPublic)
    updated.previousPublic = withoutPhotoReference(updated.previousPublic)
  await tx.remove(materialPlacePhotoCollection, key)
  await tx.set('materials', material._id, updated)
}

module.exports = {
  deleteDraftPlacePhotos,
  deletePublishedPlacePhotos,
  eraseProposalPlacePhotos,
  materialPlacePhotoCollection,
  preparePlacePhotos,
  publishDraftPlacePhotos,
  readDraftPlacePhotos,
  readPublishedPlacePhotos,
  requirePlacePhotos,
  storeDraftPlacePhotos,
}
