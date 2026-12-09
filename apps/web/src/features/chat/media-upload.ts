import axios from 'axios'

/**
 * Préparation et contrôle des photos / vidéos envoyées dans la messagerie.
 *
 * Limites du stockage (Cloudinary, offre actuelle) : image ≤ 10 Mo et ≤ 25 Mpx, vidéo ≤ 100 Mo.
 * Les photos de téléphone (souvent 48–50 Mpx) étaient refusées : elles sont désormais
 * redimensionnées et recompressées dans le téléphone avant l'envoi (plus rapide en 4G aussi).
 */
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
/** Plus grand côté d'une photo envoyée (≈ 4 Mpx en 4:3 — net sur tous les écrans de téléphone). */
const IMAGE_MAX_SIDE = 2048
const IMAGE_QUALITY = 0.85
/** En dessous, la photo est envoyée telle quelle (déjà légère et dans les limites). */
const IMAGE_KEEP_BELOW_BYTES = 1.5 * 1024 * 1024

export type MediaKind = 'IMAGE' | 'VIDEO'

export function mediaKindOf(file: File): MediaKind | null {
  if (file.type.startsWith('image/')) return 'IMAGE'
  if (file.type.startsWith('video/')) return 'VIDEO'
  // Certains sélecteurs Android ne donnent pas de type MIME : on se fie à l'extension
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  if (['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'gif'].includes(ext)) return 'IMAGE'
  if (['mp4', 'mov', 'm4v', '3gp', 'webm', 'mkv'].includes(ext)) return 'VIDEO'
  return null
}

/** Clé i18n de l'erreur si le fichier ne peut pas être envoyé, sinon null. */
export function validateMediaFile(file: File, kind: MediaKind): string | null {
  if (kind === 'VIDEO' && file.size > MAX_VIDEO_BYTES) return 'chatDetails.upload.videoTooLarge'
  return null
}

/**
 * Photo redimensionnée (plus grand côté IMAGE_MAX_SIDE) et recompressée en JPEG.
 * Si le navigateur ne sait pas la décoder (ex. HEIC sur Android), la photo d'origine est renvoyée :
 * le serveur décidera (et l'erreur affichée sera précise).
 */
export async function prepareImageForUpload(file: File): Promise<File> {
  if (file.type === 'image/gif') return file // animation conservée
  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const { width, height } = bitmap
    const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(width, height))
    if (scale === 1 && file.size <= IMAGE_KEEP_BELOW_BYTES) return file
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width * scale)
    canvas.height = Math.round(height * scale)
    const ctx = canvas.getContext('2d')
    if (!ctx) return file
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', IMAGE_QUALITY))
    if (!blob || blob.size >= file.size) return file
    const name = file.name.replace(/\.[^.]+$/, '') + '.jpg'
    return new File([blob], name, { type: 'image/jpeg', lastModified: Date.now() })
  } catch {
    return file
  } finally {
    bitmap?.close()
  }
}

/** Clé i18n décrivant précisément l'échec d'un envoi de média. */
export function uploadErrorKey(err: unknown, kind: MediaKind | 'AUDIO'): string {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status
    const code = (err.response?.data as { code?: string } | undefined)?.code
    if (status === 413 || code === 'FILE_TOO_LARGE') {
      if (kind === 'AUDIO') return 'chatDetails.upload.audioTooLarge'
      return kind === 'VIDEO' ? 'chatDetails.upload.videoTooLarge' : 'chatDetails.upload.imageTooLarge'
    }
    if (code === 'UNSUPPORTED_MEDIA') return 'chatDetails.upload.unsupported'
    if (!err.response || err.code === 'ECONNABORTED' || err.code === 'ERR_NETWORK') return 'chatDetails.upload.network'
  }
  if (kind === 'AUDIO') return 'chatDetails.erreurDEnvoiDeLa'
  return kind === 'VIDEO' ? 'chatDetails.upload.videoFailed' : 'chatDetails.upload.imageFailed'
}

/**
 * Délai maximal d'un envoi de fichier : proportionnel à sa taille (débit montant lent en 4G),
 * pour qu'une vidéo de 50 Mo ne soit jamais coupée en route. Au moins 3 minutes.
 */
export function uploadTimeoutMs(bytes: number): number {
  const MIN_UPLOAD_BYTES_PER_SECOND = 48 * 1024
  return Math.max(180_000, Math.ceil(bytes / MIN_UPLOAD_BYTES_PER_SECOND) * 1000 + 60_000)
}

/**
 * URL de lecture d'un vocal : les vocaux WebM (Android) sont demandés en MP3 à Cloudinary.
 * Le WebM n'indique pas sa durée (affichage 0:00, progression impossible) et n'est pas lu par
 * les iPhone antérieurs à iOS 17.4 ; le MP3 est lisible partout, avec sa durée.
 */
export function playableAudioUrl(src: string): string {
  return /^https:\/\/res\.cloudinary\.com\/[^/]+\/video\/upload\/.+\.webm$/i.test(src)
    ? src.replace(/\.webm$/i, '.mp3')
    : src
}

/** Image d'aperçu d'une vidéo Cloudinary (1re image), sinon undefined. */
export function videoPosterUrl(src: string): string | undefined {
  return /^https:\/\/res\.cloudinary\.com\/[^/]+\/video\/upload\/.+\.\w+$/i.test(src)
    ? src.replace(/\.\w+$/, '.jpg')
    : undefined
}

/** Texte réduit à une seule URL (aucun autre mot) : ce n'est pas une vraie légende. */
export function isBareUrl(text: string | null | undefined): boolean {
  return !!text && /^https?:\/\/\S+$/.test(text.trim())
}

/** URL d'image Cloudinary (ancien message texte contenant seulement une photo). */
export function isCloudinaryImageUrl(text: string | null | undefined): boolean {
  return !!text && /^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/\S+$/.test(text.trim())
}

/**
 * Image transparente de 1 px utilisée comme `poster` des vidéos : sans poster, la WebView Android affiche
 * son image d'attente par défaut (grand rond + triangle Play, étirée à la taille de la vidéo).
 */
export const TRANSPARENT_POSTER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
