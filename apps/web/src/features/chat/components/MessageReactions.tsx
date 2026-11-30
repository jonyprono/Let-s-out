import { useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { MessageReaction } from '../api'

export interface ReactionGroup {
  emoji: string
  count: number
  /** L'utilisateur connecté a mis cette réaction */
  mine: boolean
  users: { id: string; name: string }[]
}

/** Regroupe les réactions par emoji (ordre d'apparition conservé). */
export function groupReactions(reactions: MessageReaction[], myId: string | undefined, fallbackName: string): ReactionGroup[] {
  const map = new Map<string, ReactionGroup>()
  for (const r of reactions) {
    let g = map.get(r.emoji)
    if (!g) {
      g = { emoji: r.emoji, count: 0, mine: false, users: [] }
      map.set(r.emoji, g)
    }
    g.count++
    if (r.userId === myId) g.mine = true
    g.users.push({ id: r.userId, name: r.user?.profile?.displayName || fallbackName })
  }
  return [...map.values()]
}

/**
 * Pastille de réactions (style WhatsApp) posée à cheval sur le bas de la bulle :
 * emojis dans une pilule, suivis du nombre quand une même réaction est mise plusieurs fois.
 */
export function ReactionPill({ groups, onOpen }: { groups: ReactionGroup[]; onOpen: () => void }) {
  const { t } = useTranslation()
  const total = groups.reduce((n, g) => n + g.count, 0)
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onOpen() }}
      onContextMenu={(e) => e.stopPropagation()}
      aria-label={t('chatDetails.reactionsAria', { count: total })}
      className="relative !min-h-0 !min-w-0 !inline-flex items-center gap-1 h-[22px] px-[6px] rounded-full after:absolute after:-inset-2 after:content-[''] bg-white dark:bg-[#2A2A2A] border border-white/80 dark:border-gray-800 shadow-sm text-[12px] leading-none active:scale-95 transition-transform whitespace-nowrap"
    >
      {groups.map((g) => (
        <span key={g.emoji} className="inline-flex items-center gap-0.5">
          <span aria-hidden="true">{g.emoji}</span>
          {g.count > 1 && <span className="text-[11px] font-semibold text-gray-600 dark:text-gray-300 tabular-nums">{g.count}</span>}
        </span>
      ))}
    </button>
  )
}

/**
 * Qui a réagi : liste par emoji. Toucher SA réaction la retire (l'API bascule la réaction).
 */
export function ReactionsSheet({ groups, myId, onClose, onRemoveMine }: {
  groups: ReactionGroup[]
  myId: string | undefined
  onClose: () => void
  onRemoveMine: (emoji: string) => void
}) {
  const { t } = useTranslation()
  const rows = useMemo(
    () => groups.flatMap((g) => g.users.map((u) => ({ ...u, emoji: g.emoji }))),
    [groups],
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-end justify-center" role="dialog" aria-modal="true" aria-label={t('chatDetails.reactionsTitle')}>
      <div className="absolute inset-0 bg-black/40 animate-in fade-in duration-150" onClick={onClose} />
      <div
        className="relative w-full max-w-lg bg-white dark:bg-[#1A1A1A] rounded-t-3xl shadow-2xl flex flex-col max-h-[70vh] animate-in slide-in-from-bottom duration-200"
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 1rem)' }}
      >
        <div className="flex justify-center pt-3 pb-1">
          <div className="w-10 h-1 rounded-full bg-gray-300 dark:bg-gray-600" />
        </div>
        <div className="px-5 pt-1 pb-3 border-b border-gray-100 dark:border-white/10 flex items-center gap-2">
          <p className="text-[16px] font-bold text-gray-900 dark:text-white"><span>{t('chatDetails.reactionsTitle')}</span></p>
          <span className="text-[13px] text-gray-400 tabular-nums">{rows.length}</span>
          <span className="ml-auto inline-flex gap-1 text-[18px]" aria-hidden="true">
            {groups.map((g) => <span key={g.emoji}>{g.emoji}</span>)}
          </span>
        </div>
        <div className="overflow-y-auto px-3 py-2">
          {rows.map((r) => {
            const mine = !!myId && r.id === myId
            return (
              <button
                key={`${r.emoji}-${r.id}`}
                type="button"
                disabled={!mine}
                onClick={() => { if (mine) { onRemoveMine(r.emoji); onClose() } }}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-2xl text-left enabled:hover:bg-gray-50 dark:enabled:hover:bg-white/5 enabled:active:bg-gray-100 dark:enabled:active:bg-white/10 disabled:cursor-default"
              >
                <span className="w-9 h-9 rounded-full bg-gray-100 dark:bg-white/10 flex items-center justify-center text-[13px] font-bold text-gray-500 dark:text-gray-300 shrink-0">
                  {(mine ? t('chatDetails.reactionsYou') : r.name).charAt(0).toUpperCase()}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-[15px] font-semibold text-gray-900 dark:text-white truncate"><span>{mine ? t('chatDetails.reactionsYou') : r.name}</span></span>
                  {mine && <span className="block text-[12px] text-gray-400"><span>{t('chatDetails.reactionsTapToRemove')}</span></span>}
                </span>
                <span className="text-[22px] shrink-0" aria-hidden="true">{r.emoji}</span>
              </button>
            )
          })}
        </div>
      </div>
    </div>,
    document.body,
  )
}
