import { useState } from 'react'
import { TRANSPARENT_POSTER } from '../media-upload'

/**
 * Aperçu d'une vidéo avant envoi (« Envoyer une vidéo ») : ratio d'origine conservé, 1re image affichée,
 * petit indicateur de chargement de taille fixe tant que la vidéo n'est pas décodée — jamais l'image
 * d'attente par défaut de la WebView Android (grand rond + triangle étirés).
 */
export function PendingVideoPreview({ src }: { src: string }) {
  const [ready, setReady] = useState(false)
  return (
    <div className="relative flex items-center justify-center w-full h-full">
      <video
        // #t=0.001 : affiche la 1re image au lieu d'un cadre vide
        src={`${src}#t=0.001`}
        poster={TRANSPARENT_POSTER}
        controls
        playsInline
        muted
        preload="metadata"
        onLoadedData={() => setReady(true)}
        onError={() => setReady(true)}
        className={`max-h-[70vh] w-auto max-w-full mx-auto rounded-2xl object-contain bg-black shadow-xl transition-opacity duration-200 ${ready ? 'opacity-100' : 'opacity-0'}`}
      />
      {!ready && (
        <span className="absolute w-12 h-12 rounded-full bg-black/40 flex items-center justify-center" aria-hidden="true">
          <span className="w-6 h-6 rounded-full border-2 border-white/80 border-t-transparent animate-spin" />
        </span>
      )}
    </div>
  )
}
