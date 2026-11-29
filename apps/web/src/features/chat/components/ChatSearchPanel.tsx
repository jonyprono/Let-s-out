import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, Search, Loader2 } from 'lucide-react'
import { format } from 'date-fns'
import { chatApi, type MessageSearchResult } from '@/features/chat/api'
import { dateLocale } from '@/lib/locale'

interface ChatSearchPanelProps {
  conversationId: string
  onClose: () => void
  /** Résultat choisi : la discussion va jusqu'au message. */
  onSelect: (result: MessageSearchResult) => void
}

/** Texte avec le terme recherché mis en évidence (sans HTML injecté). */
function Highlighted({ text, query }: { text: string; query: string }) {
  const i = text.toLowerCase().indexOf(query.toLowerCase())
  if (i < 0 || !query) return <span>{text}</span>
  // Extrait centré sur la correspondance pour les longs messages
  const start = Math.max(0, i - 40)
  const prefix = start > 0 ? '…' : ''
  return (
    <span>
      {prefix}{text.slice(start, i)}
      <mark className="bg-[#FF7A00]/25 text-inherit rounded px-0.5">{text.slice(i, i + query.length)}</mark>
      {text.slice(i + query.length)}
    </span>
  )
}

/** « Rechercher dans la discussion » : plein écran, résultats du plus récent au plus ancien. */
export function ChatSearchPanel({ conversationId, onClose, onSelect }: ChatSearchPanelProps) {
  const { t } = useTranslation()
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')

  // Recherche lancée 300 ms après la dernière frappe
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), 300)
    return () => clearTimeout(timer)
  }, [input])

  const { data: results, isFetching } = useQuery({
    queryKey: ['chat', 'search', conversationId, query],
    queryFn: () => chatApi.searchMessages(conversationId, query),
    enabled: query.length >= 2,
    staleTime: 30_000,
  })

  return (
    <div className="fixed inset-0 z-[150] bg-[var(--color-background-primary)] flex flex-col animate-in fade-in duration-150">
      <div className="flex items-center gap-2 px-3 pt-safe-4 pt-3 pb-3 border-b border-[var(--border-default)] shrink-0">
        <button
          type="button"
          onClick={onClose}
          aria-label={t('chatOptions.closeSearch')}
          className="w-10 h-10 flex items-center justify-center rounded-full active:scale-95"
        >
          <ChevronLeft className="w-6 h-6 text-[var(--color-text-primary)]" />
        </button>
        <div className="flex-1 flex items-center gap-2 h-10 px-3 rounded-full bg-[var(--color-background-secondary)]">
          <Search className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
          <input
            autoFocus
            type="search"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={t('chatOptions.searchPlaceholder')}
            className="flex-1 min-w-0 bg-transparent text-[16px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-placeholder)] focus:outline-none"
          />
          {isFetching && <Loader2 className="w-4 h-4 animate-spin text-[var(--color-text-secondary)] shrink-0" />}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
        {query.length < 2 ? (
          <p className="px-6 pt-10 text-center text-[13px] text-[var(--color-text-secondary)]"><span>{t('chatOptions.searchHint')}</span></p>
        ) : results && results.length === 0 && !isFetching ? (
          <p className="px-6 pt-10 text-center text-[13px] text-[var(--color-text-secondary)]"><span>{t('chatOptions.searchEmpty', { q: query })}</span></p>
        ) : (
          <ul>
            {(results ?? []).map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => onSelect(r)}
                  className="w-full text-left px-4 py-3 border-b border-[var(--border-default)] active:bg-[var(--color-background-secondary)]"
                >
                  <div className="flex items-center justify-between gap-2 mb-0.5">
                    <span className="text-[13px] font-semibold text-[var(--color-text-primary)] truncate">
                      <span>{r.sender?.profile?.displayName ?? t('chatDetails.quelquUn')}</span>
                    </span>
                    <span className="text-[11px] text-[var(--color-text-secondary)] shrink-0">
                      {format(new Date(r.createdAt), 'd MMM yyyy, HH:mm', { locale: dateLocale() })}
                    </span>
                  </div>
                  <p className="text-[14px] text-[var(--color-text-secondary)] line-clamp-2 break-words">
                    {r.type === 'IMAGE' && <span>{t('chatDetails.photo')} · </span>}
                    <Highlighted text={r.content ?? ''} query={query} />
                  </p>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
