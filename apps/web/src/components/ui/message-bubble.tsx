import * as React from "react"
import { cn } from "@/lib/utils"
import { optimizeImageUrl } from "@/lib/cloudinary-image"
import { useTranslation } from "react-i18next"

export interface MessageBubbleProps extends React.HTMLAttributes<HTMLDivElement> {
  content?: string;
  time: string;
  isSender?: boolean;
  imageUrl?: string;
  avatarUrl?: string;
  showAvatar?: boolean;
  senderName?: string;
  showSpacer?: boolean;
  onAvatarClick?: () => void;
  onImageClick?: () => void;
  status?: 'sending' | 'sent' | 'delivered' | 'read';
  bubbleClassName?: string;
  /** Photo en cours d'envoi : pourcentage envoyé (0–100) */
  uploadProgress?: number;
  /** Toucher la citation : aller au message d'origine (comme WhatsApp) */
  onReplyClick?: () => void;
  replyTo?: {
    senderName: string;
    content: string;
    type?: string;
  };
  children?: React.ReactNode;
  /** Pastille de réactions posée à cheval sur le bas de la bulle (style WhatsApp) */
  reactions?: React.ReactNode;
}

function renderContent(text: string) {
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  const parts = text.split(urlRegex);
  return parts.map((part, i) => {
    if (part.match(urlRegex)) {
      return (
        <a 
          key={i} 
          href={part} 
          target="_blank" 
          rel="noopener noreferrer" 
          className="text-blue-500 dark:text-blue-400 hover:underline break-all"
          onClick={(e) => e.stopPropagation()}
        >
          {part}
        </a>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

export function MessageBubble({
  content,
  time,
  isSender = false,
  imageUrl,
  avatarUrl,
  showAvatar,
  senderName,
  showSpacer = false,
  onAvatarClick,
  onImageClick,
  onReplyClick,
  uploadProgress,
  status,
  bubbleClassName,
  className,
  children,
  reactions,
  ...props
}: MessageBubbleProps) {
  const { t } = useTranslation()
  /** Aperçu d'un message cité (type média → libellé traduit au lieu de l'URL du fichier) */
  const replyPreview = (r: NonNullable<MessageBubbleProps['replyTo']>) =>
    r.type === 'IMAGE' ? t('chatDetails.photo')
      : r.type === 'VIDEO' ? t('chatDetails.video2')
      : r.type === 'AUDIO' ? t('chatDetails.voiceNote')
      : r.content

  const renderStatusIcon = () => {
    if (!isSender || !status) return null;
    
    if (status === 'sending') {
      return (
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="ml-1 opacity-70">
          <circle cx="12" cy="12" r="10"></circle>
          <polyline points="12 6 12 12 16 14"></polyline>
        </svg>
      );
    }
    if (status === 'sent') {
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="ml-1 opacity-70">
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
      );
    }
    if (status === 'delivered') {
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="ml-1 opacity-70">
          <polyline points="18 6 7 17 2 12"></polyline>
          <polyline points="22 10 16 16 14 14"></polyline>
        </svg>
      );
    }
    if (status === 'read') {
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#4CAF50" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="ml-1">
          <polyline points="18 6 7 17 2 12"></polyline>
          <polyline points="22 10 16 16 14 14"></polyline>
        </svg>
      );
    }
    return null;
  };
  return (
    <div className={cn("flex w-full gap-2", isSender ? "flex-row-reverse" : "flex-row", className)} {...props}>
      {!isSender && (showAvatar || showSpacer) && (
        <div className="flex w-8 flex-col justify-end flex-shrink-0 pb-[18px]">
          {showAvatar && (
            avatarUrl ? (
              <img
                src={optimizeImageUrl(avatarUrl, 32)}
                alt="avatar"
                loading="lazy"
                decoding="async"
                className={cn("h-8 w-8 rounded-full object-cover", onAvatarClick && "cursor-pointer active:opacity-75")}
                onClick={onAvatarClick}
              />
            ) : (
              <div 
                className={cn("h-8 w-8 rounded-full bg-gray-200 dark:bg-[#333] flex items-center justify-center text-[12px] font-bold text-gray-500 dark:text-gray-400", onAvatarClick && "cursor-pointer active:opacity-75")}
                onClick={onAvatarClick}
              >
                {senderName ? senderName.charAt(0).toUpperCase() : '?'}
              </div>
            )
          )}
        </div>
      )}
      
      <div className={cn("relative flex max-w-[85%] sm:max-w-[75%] flex-col gap-1", isSender ? "items-end" : "items-start", reactions && "mb-[14px]")}>
        {imageUrl ? (
          /* Bulle photo (style WhatsApp) : liseré de la couleur de la bulle, photo arrondie pleine largeur,
             heure + coches superposées sur un dégradé sombre (ou sous la légende s'il y en a une). */
          <div
            className={cn(
              "relative flex flex-col w-60 max-w-full p-[3px] rounded-2xl overflow-hidden",
              isSender
                ? "bg-[var(--brand-orange-100)] dark:bg-[var(--brand-orange-500)] rounded-tr-sm"
                : "bg-[var(--color-background-secondary)] rounded-tl-sm"
            )}
          >
            {props.replyTo && (
              <div onClick={(e) => { e.stopPropagation(); onReplyClick?.() }} className="flex flex-col bg-black/5 dark:bg-white/10 rounded-xl border-l-4 border-[#FF7A00] p-2 mb-[3px] cursor-pointer overflow-hidden max-w-full">
                <span className="text-[11px] font-semibold text-[#FF7A00] truncate">
                  {props.replyTo.senderName}
                </span>
                <span className="text-[12px] opacity-75 truncate max-w-[200px]">
                  <span>{replyPreview(props.replyTo)}</span>
                </span>
              </div>
            )}
            <div className="relative">
              <img
                src={optimizeImageUrl(imageUrl, 480)}
                alt={t('chatDetails.photo')}
                loading="lazy"
                decoding="async"
                className={cn(
                  "block w-full min-h-[120px] max-h-[320px] object-cover rounded-[14px] bg-black/5 transition-opacity",
                  onImageClick && "cursor-pointer active:opacity-80",
                  status === 'sending' && "opacity-60 grayscale-[30%]"
                )}
                onClick={(e) => {
                  if (onImageClick) {
                    e.stopPropagation();
                    onImageClick();
                  }
                }}
              />
              {status === 'sending' && (
                <div className="absolute inset-0 flex items-center justify-center z-10 pointer-events-none">
                  <svg className="animate-spin h-8 w-8 text-white drop-shadow-md" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                  {uploadProgress !== undefined && (
                    <span className="absolute mt-14 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-semibold text-white tabular-nums">{uploadProgress}%</span>
                  )}
                </div>
              )}
              {!content && (
                <div className="absolute inset-x-0 bottom-0 h-12 rounded-b-[14px] bg-gradient-to-t from-black/55 to-transparent pointer-events-none flex items-end justify-end px-2 pb-1.5">
                  <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-white drop-shadow">
                    {time}
                    {isSender && renderStatusIcon()}
                  </span>
                </div>
              )}
            </div>
            {/* Légende (comme WhatsApp) : sous la photo, avec l'heure en fin de ligne */}
            {content && (
              <div className="flex flex-wrap items-end gap-2 px-2 pt-1.5 pb-0.5 text-[13px] font-poppins text-[#1B1818] dark:text-white">
                <span className="selectable-text whitespace-pre-wrap break-words w-full" style={{ wordBreak: 'break-word' }}>{content}</span>
                <span className="inline-flex items-center text-[10px] text-[var(--color-text-secondary)] dark:text-white/70 opacity-80 leading-none ml-auto shrink-0">
                  {time}
                  {isSender && renderStatusIcon()}
                </span>
              </div>
            )}
          </div>
        ) : (
          <div
            className={cn(
              "relative font-poppins text-[var(--font-size-body-medium)]",
              bubbleClassName ? bubbleClassName : cn(
                "px-3.5 py-2 rounded-[var(--radius-large)]",
                isSender
                  ? "bg-[var(--brand-orange-100)] text-[#1B1818] dark:bg-[var(--brand-orange-500)] dark:text-white rounded-tr-sm"
                  : "bg-[var(--color-background-secondary)] text-[#1B1818] dark:text-white rounded-tl-sm"
              )
            )}
          >
            {/* Citation au-dessus du contenu, y compris pour les vocaux / vidéos (passés en children) */}
            <div className="flex flex-col gap-1 w-full">
              {props.replyTo && (
                <div onClick={(e) => { e.stopPropagation(); onReplyClick?.() }} className="flex flex-col bg-black/5 dark:bg-white/10 rounded-md border-l-4 border-[#FF7A00] p-2 mb-1 cursor-pointer overflow-hidden max-w-full">
                  <span className="text-[11px] font-semibold text-[#FF7A00] truncate">
                    {props.replyTo.senderName}
                  </span>
                  <span className="text-[12px] opacity-75 truncate max-w-[200px]">
                    <span>{replyPreview(props.replyTo)}</span>
                  </span>
                </div>
              )}
              {children ? (
                children
              ) : (
                <div className="flex flex-wrap items-end gap-2">
                  <span className="selectable-text whitespace-pre-wrap break-words w-full" style={{ wordBreak: 'break-word' }}>
                    {content ? renderContent(content) : null}
                  </span>
                  <span className="inline-flex items-center text-[10px] text-[var(--color-text-secondary)] opacity-70 leading-none ml-auto shrink-0 mt-1">
                    {time}
                    {renderStatusIcon()}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}
        {/* Réactions : ancrées au bord bas de la bulle — à droite pour mes messages, à gauche sinon */}
        {reactions && (
          <div className={cn("absolute -bottom-[17px] z-10", isSender ? "right-3" : "left-3")}>
            {reactions}
          </div>
        )}
      </div>

      {isSender && (showAvatar || showSpacer) && (
        <div className="flex w-8 flex-col justify-end flex-shrink-0 pb-[18px]">
          {showAvatar && (
            avatarUrl ? (
              <img
                src={optimizeImageUrl(avatarUrl, 32)}
                alt="avatar"
                loading="lazy"
                decoding="async"
                className={cn("h-8 w-8 rounded-full object-cover", onAvatarClick && "cursor-pointer active:opacity-75")}
                onClick={onAvatarClick}
              />
            ) : (
              <div 
                className={cn("h-8 w-8 rounded-full bg-gray-200 dark:bg-[#333] flex items-center justify-center text-[12px] font-bold text-gray-500 dark:text-gray-400", onAvatarClick && "cursor-pointer active:opacity-75")}
                onClick={onAvatarClick}
              >
                {senderName ? senderName.charAt(0).toUpperCase() : '?'}
              </div>
            )
          )}
        </div>
      )}
    </div>
  )
}

