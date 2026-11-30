import { useLocation, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Radio } from 'lucide-react'
import { hapticFeedback } from '@/lib/haptics'

/** Seul écran où le raccourci OUT RADAR est affiché */
const HOME_PATH = '/home'

/**
 * Raccourci flottant vers OUT RADAR (page d'accueil UNIQUEMENT), au-dessus de la barre de
 * navigation, en bas à droite. Bouton fixe, sans animation.
 *
 * z-[45] : au-dessus du contenu de l'accueil mais SOUS toute fenêtre plein écran ouverte depuis
 * l'accueil (lecteur OUT VLOG z-100, vidéo de page z-90, fiche publication z-100, photos z-150,
 * commentaires z-110…). Avant (z-1050), il restait par-dessus le lecteur OUT VLOG et masquait
 * le bouton de partage.
 */
export function RadarFab() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { t } = useTranslation()
  if (pathname !== HOME_PATH) return null
  return (
    <div className="fixed bottom-[100px] right-5 z-[45]">
      <button
        type="button"
        onClick={() => { hapticFeedback.impact(); navigate('/radar') }}
        aria-label={t('home.openRadar')}
        className="w-11 h-11 rounded-[14px] bg-[#FF7A00] shadow-lg flex items-center justify-center active:scale-95 transition-transform"
      >
        <Radio className="w-5 h-5 text-white" strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  )
}
