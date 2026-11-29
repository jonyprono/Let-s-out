import type { FastifyInstance } from 'fastify'
import path from 'path'
import { v4 as uuidv4 } from 'uuid'
import { uploadBufferToCloudinary } from '../../services/cloudinary.service'

/** Limites du stockage Cloudinary (offre actuelle) : image ≤ 10 Mo (et ≤ 25 Mpx), vidéo ≤ 100 Mo. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_VIDEO_BYTES = 100 * 1024 * 1024

/** Extension déduite du type MIME quand le nom de fichier n'en a pas (sélecteurs Android). */
const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
  'image/heic': '.heic', 'image/heif': '.heif',
  'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/3gpp': '.3gp', 'video/webm': '.webm', 'video/x-matroska': '.mkv',
  'audio/webm': '.webm', 'audio/mp4': '.m4a', 'audio/mpeg': '.mp3', 'audio/ogg': '.ogg', 'audio/aac': '.aac',
}

type UploadFailure = { status: number; body: { error: string; code: string } }

const tooLarge = (isVideo: boolean): UploadFailure => ({
  status: 413,
  body: { error: isVideo ? 'Vidéo trop volumineuse (100 Mo maximum).' : 'Image trop volumineuse.', code: 'FILE_TOO_LARGE' },
})

/** Erreur Cloudinary → réponse précise (taille / résolution / format) plutôt qu'un 500 générique. */
function mapCloudinaryError(err: unknown, isVideo: boolean): UploadFailure | null {
  const message = (err as { message?: string } | null)?.message ?? ''
  if (/too large|maximum is|resolution|megapixel/i.test(message)) return tooLarge(isVideo)
  if (/invalid image|unsupported|invalid video|unknown file format/i.test(message)) {
    return { status: 415, body: { error: 'Format de fichier non pris en charge.', code: 'UNSUPPORTED_MEDIA' } }
  }
  return null
}

export default async function uploadRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.authenticate)

  app.post('/upload', async (req, reply) => {
    let data
    try {
      data = await req.file()
    } catch (err) {
      app.log.warn({ err }, '[chat upload] multipart invalide')
      return reply.code(400).send({ error: 'Requête d\'envoi invalide', code: 'INVALID_UPLOAD' })
    }
    if (!data) {
      return reply.code(400).send({ error: 'No file uploaded', code: 'NO_FILE' })
    }

    const mime = data.mimetype || ''
    const ext = path.extname(data.filename || '').toLowerCase() || EXT_BY_MIME[mime] || ''
    const isVideo = mime.startsWith('video/') || /\.(mp4|mov|m4v|3gp|webm|mkv)$/i.test(ext)
    const isImage = mime.startsWith('image/')
    const filename = `${uuidv4()}${ext}`

    let buffer: Buffer
    try {
      buffer = await data.toBuffer()
    } catch (err) {
      // Limite du plugin multipart dépassée (FST_REQ_FILE_TOO_LARGE)
      if ((err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') {
        const f = tooLarge(isVideo)
        return reply.code(f.status).send(f.body)
      }
      throw err
    }

    if ((isImage && buffer.length > MAX_IMAGE_BYTES) || (isVideo && buffer.length > MAX_VIDEO_BYTES)) {
      const f = tooLarge(isVideo)
      return reply.code(f.status).send(f.body)
    }

    try {
      const url = await uploadBufferToCloudinary(buffer, 'chat_uploads', filename)
      return reply.send({ url })
    } catch (err) {
      const mapped = mapCloudinaryError(err, isVideo)
      app.log.error({ err, mime, size: buffer.length }, '[chat upload] Cloudinary a refusé le fichier')
      if (mapped) return reply.code(mapped.status).send(mapped.body)
      return reply.code(500).send({ error: 'Upload failed', code: 'UPLOAD_FAILED' })
    }
  })
}
