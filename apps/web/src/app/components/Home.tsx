import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, memo } from 'react';
import i18n from '@/lib/i18n'
import { Loader2, WifiOff, RefreshCw, MoreVertical, Copy, Pencil, Trash2, X, Maximize2 } from 'lucide-react';
import { toast } from 'sonner';
import { EventMediaFeed } from '@/features/events/components/EventMediaFeed';
import { Search01Icon } from 'hugeicons-react';
import { NotificationIconWithBadge } from '@/components/shared/NotificationIconWithBadge';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { eventsApi, Event as AppEvent } from '@/features/events/api';
import { useNotifications } from '@/features/notifications/api';
import { usersApi } from '@/features/users/api';
import { hapticFeedback } from '@/lib/haptics';
import { RadarFab } from '@/components/shared/RadarFab';
import { requestScrollToTop, SCROLL_TO_TOP_EVENT } from '@/lib/scroll-to-top';
import PullToRefresh from 'react-simple-pull-to-refresh';
import { useIsOnline } from '@/hooks/useIsOnline';
import { PermissionsRequest } from './PermissionsRequest';
import { pagesApi, PagePost } from '@/features/pages/api';
import { useConfirm } from '@/components/shared/ConfirmContext';
import { PagePostCommentsModal } from '@/features/pages/components/PagePostCommentsModal';
import { PostActionBar } from '@/features/social/components/PostActionBar';
import { usePostLike } from '@/features/social/usePostLike';
import { shareContent } from '@/lib/share-links';
import { PagePostDetailModal } from '@/features/pages/components/PagePostDetailModal';
import { PhotoLightboxModal } from '@/components/shared/PhotoLightboxModal';
import { Carousel, CarouselContent, CarouselItem, type CarouselApi } from '@/app/components/ui/carousel';
import { PageVideoPlayerModal, PageVideoItem } from '@/features/pages/components/PageVideoPlayerModal';
import { FeaturedEventCard, RowEventCard } from '@/components/ui/event-cards-v2';
import { SafeImage } from '@/components/shared/SafeImage';
import { optimizeImageUrl } from '@/lib/cloudinary-image';
import { FeedVideoPlayer } from '@/components/shared/FeedVideoPlayer';
import { ErrorRetryState } from '@/components/shared/ErrorRetryState';
import { sortFeaturedEvents, sortPopularEvents } from '@/utils/event-ranking';
import { useAuthStore } from '@/stores/auth.store';
import { apiClient } from '@/lib/api-client';
import { useTranslation } from 'react-i18next';
import { PageVerifiedBadge } from '@/features/pages/components/PageVerifiedBadge'
import { isEventLive } from '@/lib/event-status'

interface HomeProps {
  userData: any;
  onNavigate: (screen: string, id?: string) => void;
}

// Filter chips matching the design exactly
// Will be translated dynamically inside component using the keys

function getTimeFilter(key: string): { upcoming?: boolean; status?: string; date?: string; time?: string; ongoing?: string } {
  switch (key) {
    case 'ongoing':  return { status: 'PUBLISHED', ongoing: 'true' };
    case 'tonight':  return { status: 'PUBLISHED', upcoming: true, date: 'today', time: 'evening' };
    case 'tomorrow': return { status: 'PUBLISHED', upcoming: true, date: 'tomorrow' };
    case 'weekend':  return { status: 'PUBLISHED', upcoming: true, date: 'weekend' };
    default:         return { status: 'PUBLISHED', upcoming: true };
  }
}

// ── Skeleton loaders ────────────────────────────────────────────────────────────
function EventCardSkeleton() {
  return (
    <div className="flex w-full h-[110px] bg-white dark:bg-[#1A1A1A] rounded-2xl overflow-hidden shadow-sm border border-gray-100 dark:border-white/10 animate-pulse mb-4">
      <div className="w-[110px] h-full bg-gray-200 dark:bg-gray-700" />
      <div className="flex-1 p-3 space-y-2">
        <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded-full w-3/4" />
        <div className="h-3 bg-gray-100 dark:bg-gray-800 rounded-full w-1/2" />
        <div className="h-3 bg-gray-100 dark:bg-gray-800 rounded-full w-1/3" />
      </div>
    </div>
  );
}

function FeaturedSkeleton() {
  return (
    <div className="flex-shrink-0 bg-gray-200 dark:bg-gray-700 rounded-3xl overflow-hidden animate-pulse" style={{ width: 'min(82vw, 290px)', height: 'clamp(140px, 20vh, 180px)' }} />
  );
}

// Média d'un post dans le fil : ~40 % de la hauteur visible (plafonné à l'ancienne taille)
// pour que la carte entière, ligne d'actions comprise, tienne au-dessus de la barre du bas.
const POST_MEDIA_MAX_HEIGHT = 'min(40dvh, 320px)';
const POST_MEDIA_GRID_HEIGHT = 'min(40dvh, 280px)';

const PagePostCard = memo(function PagePostCard({
  post,
  onNavigate,
  onOpenVideo,
  onPostDeleted,
}: {
  post: any;
  onNavigate: (s: string, id?: string) => void;
  onOpenVideo?: (postId: string) => void;
  onPostDeleted?: (postId: string) => void;
}) {
  const me = useAuthStore(s => (s as any).user);
  const { t } = useTranslation();
  const confirm = useConfirm();
  const isCreator = me?.id === post.page.creatorId || post.isOwner;
  const [following, setFollowing] = useState(Boolean(post.isFollowing));
  const [followLoading, setFollowLoading] = useState(false);
  // « J'aime » enregistré en base (avant : état local, perdu au rechargement)
  const postLike = usePostLike({ pageId: post.page.id, postId: post.id, liked: Boolean(post.hasLiked), likesCount: post.likesCount ?? 0 });
  const [showComments, setShowComments] = useState(false);
  const [commentsCount, setCommentsCount] = useState(post._count?.comments || 0);
  const [postContent, setPostContent] = useState(post.content || '');
  const [showMenu, setShowMenu] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editInput, setEditInput] = useState(post.content || '');
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [isDeleted, setIsDeleted] = useState(false);

  // States for single publication view and multi-photo carousel + lightbox
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [carouselApi, setCarouselApi] = useState<CarouselApi>();
  const [currentSlide, setCurrentSlide] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);

  const pageAvatarUrl = post.page.avatarUrl || null;

  const isVideo = post.mediaUrls?.length > 0 && (
    post.mediaUrls[0].match(/\.(mp4|webm|mov|avi)$/i) || post.mediaUrls[0].includes('/video/')
  );

  useEffect(() => {
    if (typeof post.isFollowing === 'boolean') {
      setFollowing(post.isFollowing);
    }
  }, [post.isFollowing]);

  useEffect(() => {
    setPostContent(post.content || '');
  }, [post.content]);

  useEffect(() => {
    if (!carouselApi) return;
    const onSelect = () => {
      setCurrentSlide(carouselApi.selectedScrollSnap());
    };
    carouselApi.on('select', onSelect);
    return () => {
      carouselApi.off('select', onSelect);
    };
  }, [carouselApi]);

  if (isDeleted) return null;

  const handleFollow = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isCreator || followLoading) return;
    const previous = following;
    const next = !previous;
    setFollowing(next);
    setFollowLoading(true);
    try {
      const res = await pagesApi.follow(post.page.id);
      setFollowing(res.followed);
    } catch {
      setFollowing(previous);
    } finally {
      setFollowLoading(false);
    }
  };

  const handleCopyText = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (postContent) {
      navigator.clipboard?.writeText(postContent);
      toast.success(t('home.texteCopieDansLePresse'));
    }
    setShowMenu(false);
  };

  const handleSaveEdit = async () => {
    setIsSavingEdit(true);
    try {
      await pagesApi.updatePost(post.page.id, post.id, { content: editInput });
      setPostContent(editInput);
      toast.success(t('home.publicationModifieeAvecSucces'));
      setShowEditModal(false);
    } catch {
      toast.error(t('home.erreurLorsDeLaModification'));
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleDelete = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setShowMenu(false);
    const confirmed = await confirm({
      title: t('home.supprimerCettePublication'),
      description: t('home.voulezVousVraimentSupprimerCette'),
      confirmText: t('home.ouiSupprimer'),
      cancelText: t('home.nonAnnuler'),
      cancelMessage: t('home.suppressionAnnulee'),
    });
    if (!confirmed) return;
    try {
      await pagesApi.deletePost(post.page.id, post.id);
      setIsDeleted(true);
      toast.success(t('home.publicationSupprimeeAvecSucces'));
      onPostDeleted?.(post.id);
    } catch {
      toast.error(t('home.erreurLorsDeLaSuppression'));
    }
  };

  return (
    <>
      <div className="w-full bg-white dark:bg-[#1A1A1A] rounded-2xl overflow-hidden shadow-sm border border-gray-100 dark:border-white/10 mb-4">
        {/* Header */}
        <div className="p-3.5 flex items-center justify-between">
          <div
            className="flex items-center gap-3 min-w-0 cursor-pointer active:opacity-80 transition-opacity"
            onClick={() => onNavigate('page-view', post.page.id)}
          >
            <div className="w-10 h-10 rounded-full bg-gray-100 dark:bg-gray-800 flex items-center justify-center font-bold text-gray-500 text-xs overflow-hidden shrink-0 border border-gray-100 dark:border-gray-800">
              {pageAvatarUrl ? (
                <img src={optimizeImageUrl(pageAvatarUrl, 40)} alt={post.page.name} loading="lazy" decoding="async" className="w-full h-full object-cover" />
              ) : (
                <div
                  className="w-full h-full flex items-center justify-center bg-[#F3F4F6] dark:bg-[#262626]"
                  style={{ backgroundImage: 'radial-gradient(#D1D5DB 1px, transparent 1px)', backgroundSize: '6px 6px' }}
                >
                  <span className="text-gray-400 font-bold">{post.page.name[0]?.toUpperCase()}</span>
                </div>
              )}
            </div>
            <p className="flex items-center gap-1 min-w-0 font-semibold text-sm text-gray-900 dark:text-white leading-tight hover:underline">
              <span className="truncate">{post.page.name}</span>
              <PageVerifiedBadge page={post.page} size={14} />
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!isCreator ? (
              <button
                onClick={handleFollow}
                disabled={followLoading}
                className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-all active:scale-95 shrink-0 ${
                  following
                    ? 'bg-[#FFF2D3] text-[#FF7A00] dark:bg-[#FF7A00]/20'
                    : 'bg-[#FF7A00] text-white hover:bg-[#E06C00]'
                }`}
              >
                {following ? 'Suivi' : 'Suivre'}
              </button>
            ) : (
              <span className="text-[11px] font-medium text-gray-400 dark:text-gray-500 bg-gray-100 dark:bg-[#262626] px-2.5 py-1 rounded-full shrink-0">
                <span>{t('home.maPage')}</span>
              </span>
            )}

            {/* Menu options button */}
            <div className="relative">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowMenu((prev) => !prev);
                }}
                className="w-8 h-8 rounded-full flex items-center justify-center text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors"
                aria-label="Options"
              >
                <MoreVertical className="w-4 h-4" />
              </button>

              {showMenu && (
                <>
                  <div
                    className="fixed inset-0 z-20"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowMenu(false);
                    }}
                  />
                  <div className="absolute right-0 top-9 bg-white dark:bg-[#1A1A1A] border border-gray-100 dark:border-gray-800 rounded-2xl shadow-xl py-1 z-30 min-w-[150px] overflow-hidden">
                    {postContent && (
                      <button
                        onClick={handleCopyText}
                        className="w-full text-left px-3.5 py-2.5 text-xs text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800/60 flex items-center gap-2.5 transition-colors"
                      >
                        <Copy className="w-3.5 h-3.5 text-gray-500" /> <span>{t('home.copierLeTexte')}</span>
                      </button>
                    )}
                    {isCreator && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditInput(postContent);
                          setShowEditModal(true);
                          setShowMenu(false);
                        }}
                        className="w-full text-left px-3.5 py-2.5 text-xs text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800/60 flex items-center gap-2.5 transition-colors"
                      >
                        <Pencil className="w-3.5 h-3.5 text-gray-500" /> <span>{t('home.modifier')}</span>
                      </button>
                    )}
                    {isCreator && (
                      <button
                        onClick={handleDelete}
                        className="w-full text-left px-3.5 py-2.5 text-xs text-red-600 hover:bg-red-50 dark:hover:bg-red-950/20 flex items-center gap-2.5 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5 text-red-500" /> <span>{t('home.supprimer')}</span>
                      </button>
                    )}
                    {!isCreator && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          toast.success(t('home.publicationSignalee'));
                          setShowMenu(false);
                        }}
                        className="w-full text-left px-3.5 py-2.5 text-xs text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800/60 flex items-center gap-2.5 transition-colors"
                      >
                        <span>{t('home.signaler')}</span>
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Corps (texte + médias) ignoré par le rendu tant qu'il est hors écran. L'en-tête (menu en
            `fixed`), la barre d'actions et les fenêtres restent EN DEHORS : content-visibility les rognerait. */}
        <div className="feed-cv-body">
        {/* Content - Clicking opens single publication view */}
        {postContent && (
          <div
            className="px-4 py-3 border-t border-gray-100 dark:border-gray-800 cursor-pointer hover:bg-gray-50/50 dark:hover:bg-white/5 active:opacity-80 transition-all"
            onClick={() => setShowDetailModal(true)}
            title={t('home.afficherLaPublication')}
          >
            <p className="text-sm text-gray-800 dark:text-gray-200 whitespace-pre-wrap leading-relaxed select-text">
              {postContent}
            </p>
          </div>
        )}

        {/* Media */}
        {post.mediaUrls?.length > 0 && (
          <div className="w-full bg-black/5 dark:bg-black overflow-hidden relative">
            {isVideo ? (
              <FeedVideoPlayer
                src={post.mediaUrls[0]}
                maxHeight={POST_MEDIA_MAX_HEIGHT}
                onExpand={() => onOpenVideo?.(post.id)}
              />
            ) : post.mediaUrls.length === 1 ? (
              <div
                className="relative w-full flex items-center justify-center cursor-pointer group bg-black/5 dark:bg-black"
                style={{ maxHeight: POST_MEDIA_MAX_HEIGHT }}
                onClick={() => {
                  setLightboxIndex(0);
                  setLightboxOpen(true);
                }}
              >
                <SafeImage
                  src={post.mediaUrls[0]}
                  alt="publication"
                  className="w-full h-full object-cover"
                  style={{ maxHeight: POST_MEDIA_MAX_HEIGHT }}
                />
                <div className="absolute top-2.5 right-2.5 bg-black/70 text-white p-1.5 rounded-full opacity-0 group-hover:opacity-100 transition-opacity">
                  <Maximize2 className="w-3.5 h-3.5" />
                </div>
              </div>
            ) : post.mediaUrls.length === 2 ? (
              /* Grille 2 photos côte à côte (style Twitter / X comme Image 2) */
              <div className="grid grid-cols-2 gap-1 w-full bg-black overflow-hidden" style={{ height: POST_MEDIA_GRID_HEIGHT }}>
                {post.mediaUrls.map((url: string, idx: number) => (
                  <div
                    key={idx}
                    className="relative w-full h-full cursor-pointer overflow-hidden group bg-neutral-900"
                    onClick={() => {
                      setLightboxIndex(idx);
                      setLightboxOpen(true);
                    }}
                  >
                    <SafeImage
                      src={url}
                      alt={t('home.photo', { v0: idx + 1 })}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                    <div className="absolute top-2.5 right-2.5 bg-black/70 text-white p-1.5 rounded-full opacity-0 group-hover:opacity-100 transition-opacity">
                      <Maximize2 className="w-3.5 h-3.5" />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              /* Multi-photo carousel with swipe (> 2 photos) */
              <div className="relative w-full bg-black group" style={{ height: POST_MEDIA_GRID_HEIGHT }}>
                <Carousel setApi={setCarouselApi} className="w-full h-full">
                  <CarouselContent className="h-full">
                    {post.mediaUrls.map((url: string, idx: number) => (
                      <CarouselItem key={idx} className="h-full pl-0">
                        <div
                          className="relative w-full h-full flex items-center justify-center cursor-pointer bg-black/90"
                          onClick={() => {
                            setLightboxIndex(idx);
                            setLightboxOpen(true);
                          }}
                        >
                          <SafeImage
                            src={url}
                            alt={t('home.photo', { v0: idx + 1 })}
                            className="w-full h-full object-cover"
                          />
                        </div>
                      </CarouselItem>
                    ))}
                  </CarouselContent>
                </Carousel>

                {/* Photo counter and Enlarge button */}
                <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5 z-10">
                  <span className="bg-black/75 text-white text-[11px] font-semibold px-2 py-0.5 rounded-full border border-white/10">
                    {currentSlide + 1} / {post.mediaUrls.length}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLightboxIndex(currentSlide);
                      setLightboxOpen(true);
                    }}
                    className="bg-black/75 text-white p-1.5 rounded-full border border-white/10 hover:bg-black/90 transition-colors"
                    title={t('home.agrandirEnPleinEcran')}
                  >
                    <Maximize2 className="w-3 h-3" />
                  </button>
                </div>

                {/* Dot indicators */}
                <div className="absolute bottom-2.5 inset-x-0 flex items-center justify-center gap-1.5 pointer-events-none z-10">
                  {post.mediaUrls.map((_: any, idx: number) => (
                    <span
                      key={idx}
                      className={`h-1.5 rounded-full transition-all duration-300 ${
                        idx === currentSlide ? 'w-4 bg-[#FF7A00]' : 'w-1.5 bg-white/60'
                      }`}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        </div>

        {/* Barre d'actions épurée (style X) : icônes + compteurs, like enregistré + retour haptique */}
        <PostActionBar
          className="border-t border-gray-100 dark:border-gray-800 py-1.5"
          liked={postLike.liked}
          likesCount={postLike.likesCount}
          onLike={postLike.toggle}
          commentsCount={commentsCount}
          onComment={() => setShowComments(true)}
          onShare={() => shareContent({ kind: 'post', id: post.id }, { title: post.page.name, text: postContent })}
        />
      </div>
      {/* Direct Comment Sheet */}
      <PagePostCommentsModal
        pageId={post.page.id}
        postId={post.id}
        pageName={post.page.name}
        pageCreatorId={post.page.creatorId}
        open={showComments}
        onClose={() => setShowComments(false)}
        onCommentAdded={() => setCommentsCount((c: number) => c + 1)}
      />

      {/* Single Publication View Modal */}
      <PagePostDetailModal
        post={post}
        open={showDetailModal}
        onClose={() => setShowDetailModal(false)}
        onNavigate={onNavigate}
        onPostDeleted={onPostDeleted}
        onOpenVideo={onOpenVideo}
      />

      {/* Facebook-style Fullscreen Photo Lightbox with Zoom */}
      <PhotoLightboxModal
        images={post.mediaUrls || []}
        initialIndex={lightboxIndex}
        isOpen={lightboxOpen}
        onClose={() => setLightboxOpen(false)}
        title={post.page?.name}
      />

      {/* Edit Post Modal */}
      {showEditModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-[#1A1A1A] rounded-3xl p-5 shadow-2xl border border-gray-100 dark:border-gray-800">
            <div className="flex items-center justify-between pb-3 border-b border-gray-100 dark:border-gray-800 mb-4">
              <h3 className="font-bold text-base text-gray-900 dark:text-white"><span>{t('home.modifierLaPublication')}</span></h3>
              <button
                onClick={() => setShowEditModal(false)}
                className="w-8 h-8 rounded-full flex items-center justify-center text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <textarea
              value={editInput}
              onChange={(e) => setEditInput(e.target.value)}
              rows={5}
              placeholder={t('home.texteDeVotrePublication')}
              className="w-full p-3.5 rounded-2xl bg-gray-50 dark:bg-gray-900/60 border border-gray-200 dark:border-gray-800 text-[16px] text-gray-900 dark:text-white placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[#FF7A00] resize-none"
            />

            <div className="flex items-center justify-end gap-2.5 mt-4">
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                disabled={isSavingEdit}
                className="px-4 py-2 rounded-full text-xs font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
              >
                <span>{t('home.annuler')}</span>
              </button>
              <button
                type="button"
                onClick={handleSaveEdit}
                disabled={isSavingEdit}
                className="px-5 py-2 rounded-full text-xs font-semibold bg-[#FF7A00] hover:bg-[#E06C00] text-white shadow-md shadow-[#FF7A00]/20 active:scale-95 transition-all flex items-center gap-1.5"
              >
                {isSavingEdit && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{t('home.enregistrer')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
});

// ── Stats Banner with real data ─────────────────────────────────────────────────
function StatsBanner({ eventsThisWeek, friendsCount, joinedCount, rating }: {
  eventsThisWeek: number;
  friendsCount: number;
  joinedCount: number;
  rating: number;
}) {
  const { t } = useTranslation();
  return (
    <div className="mx-4 mb-3 bg-[#FF7A00] rounded-[18px] px-4 py-2.5 flex items-center justify-between shadow-md">
      {/* Events this week */}
      <div className="flex flex-col items-center gap-0.5 flex-1">
        <div className="w-7 h-7 rounded-full bg-white/20 flex items-center justify-center mb-0.5">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
            <rect x="3" y="4" width="18" height="18" rx="3" stroke="white" strokeWidth="1.8"/>
            <path d="M16 2v4M8 2v4M3 10h18" stroke="white" strokeWidth="1.8" strokeLinecap="round"/>
          </svg>
        </div>
        <span className="text-white font-bold text-[16px] leading-none">{eventsThisWeek}</span>
        <span className="text-white/90 text-[8.5px] text-center font-medium leading-tight whitespace-pre-line">{t('home.stats.eventsThisWeek')}</span>
      </div>

      <div className="w-px h-8 bg-white/25" />

      {/* Friends/Participants */}
      <div className="flex flex-col items-center gap-0.5 flex-1">
        <div className="w-7 h-7 rounded-full bg-white/20 flex items-center justify-center mb-0.5">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
            <circle cx="9" cy="7" r="4" stroke="white" strokeWidth="1.8"/>
            <path d="M3 20c0-3.866 2.686-7 6-7s6 3.134 6 7" stroke="white" strokeWidth="1.8" strokeLinecap="round"/>
            <path d="M16 3.5a4 4 0 0 1 0 7M21 20c0-3.866-2.686-7-6-7" stroke="white" strokeWidth="1.8" strokeLinecap="round"/>
          </svg>
        </div>
        <span className="text-white font-bold text-[16px] leading-none">{friendsCount}</span>
        <span className="text-white/90 text-[8.5px] text-center font-medium leading-tight whitespace-pre-line">{t('home.stats.participants')}</span>
      </div>

      <div className="w-px h-8 bg-white/25" />

      {/* Joined events */}
      <div className="flex flex-col items-center gap-0.5 flex-1">
        <div className="w-7 h-7 rounded-full bg-white/20 flex items-center justify-center mb-0.5">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
            <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>
        <span className="text-white font-bold text-[16px] leading-none">{joinedCount}</span>
        <span className="text-white/90 text-[8.5px] text-center font-medium leading-tight whitespace-pre-line">{t('home.stats.joinedEvents')}</span>
      </div>

      <div className="w-px h-8 bg-white/25" />

      {/* Rating */}
      <div className="flex flex-col items-center gap-0.5 flex-1">
        <div className="w-7 h-7 rounded-full bg-white/20 flex items-center justify-center mb-0.5">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
            <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" stroke="white" strokeWidth="1.8" strokeLinejoin="round"/>
          </svg>
        </div>
        <span className="text-white font-bold text-[16px] leading-none">{rating > 0 ? rating.toFixed(1) : '-'}</span>
        <span className="text-white/90 text-[8.5px] text-center font-medium leading-tight whitespace-pre-line">{t('home.stats.averageRating')}</span>
      </div>
    </div>
  );
}

// ── Carrousel « À ne pas manquer » ─────────────────────────────────────────────
// Isolé de Home : l'index courant (points + défilement auto) ne re-rend plus tout le fil.
// Défilement auto mis en pause pendant un toucher, hors écran ou app en arrière-plan.
const FEATURED_AUTOPLAY_MS = 4500;
const FEATURED_RESUME_AFTER_TOUCH_MS = 6000;

const FeaturedCarousel = memo(function FeaturedCarousel({
  events,
  onOpen,
}: {
  events: AppEvent[];
  onOpen: (id: string) => void;
}) {
  const [featuredIndex, setFeaturedIndex] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pausedUntil = useRef(0);
  const inView = useRef(true);
  const count = events.length;
  // AUCUNE lecture de position pendant le défilement (scrollLeft / offsetWidth forcent une mise en
  // page à chaque image de l'animation) :
  //  - défilement automatique : la carte cible est connue → index posé directement ;
  //  - glissé au doigt : un IntersectionObserver (asynchrone, hors du fil de rendu) signale la carte
  //    visible à plus de 60 %.
  // La largeur n'est lue qu'au montage et au redimensionnement (rotation), pour l'auto-défilement.
  const widthRef = useRef(0);
  const indexRef = useRef(0);
  const autoScrollUntil = useRef(0); // pendant l'animation automatique, l'observateur est ignoré

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    widthRef.current = el.offsetWidth;
    if (typeof ResizeObserver === 'undefined') return;
    // Rappelé seulement quand la taille change (rotation, fenêtre) — jamais pendant le défilement
    const ro = new ResizeObserver(() => { widthRef.current = el.offsetWidth; });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Carte visible lors d'un glissé manuel
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || count === 0 || typeof IntersectionObserver === 'undefined') return;
    const cards = Array.from(el.children) as HTMLElement[];
    const ratios = new Map<Element, number>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) ratios.set(e.target, e.intersectionRatio);
      if (Date.now() < autoScrollUntil.current) return;
      let best = -1, bestRatio = 0.6;
      cards.forEach((c, i) => { const r = ratios.get(c) ?? 0; if (r >= bestRatio) { best = i; bestRatio = r; } });
      if (best >= 0 && best !== indexRef.current) {
        indexRef.current = best;
        setFeaturedIndex(best);
      }
    }, { root: el, threshold: [0.6, 0.9] });
    cards.forEach((c) => io.observe(c));
    return () => io.disconnect();
  }, [count, events]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([entry]) => { inView.current = entry.isIntersecting; });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (count === 0) return;
    const interval = setInterval(() => {
      if (document.hidden || !inView.current || Date.now() < pausedUntil.current) return;
      const next = (indexRef.current + 1) % count;
      const el = scrollRef.current;
      if (el) {
        // L'animation traverse les cartes intermédiaires (retour au début) : l'observateur est
        // ignoré pendant ce temps, l'index posé ci-dessous fait foi.
        autoScrollUntil.current = Date.now() + 1200;
        // Dernier élément → retour au début ; sinon on avance d'une carte (~85 % de la largeur)
        el.scrollTo({ left: next === 0 ? 0 : next * ((widthRef.current || el.offsetWidth) * 0.85), behavior: 'smooth' });
      }
      indexRef.current = next;
      setFeaturedIndex(next);
    }, FEATURED_AUTOPLAY_MS);
    return () => clearInterval(interval);
  }, [count]);

  // Le doigt reprend la main : l'observateur suit à nouveau la carte visible immédiatement
  const pause = () => { pausedUntil.current = Date.now() + FEATURED_RESUME_AFTER_TOUCH_MS; autoScrollUntil.current = 0; };

  return (
    <>
      <div
        ref={scrollRef}
        className="flex gap-4 overflow-x-auto px-4 pb-2 snap-x snap-mandatory after:content-[''] after:w-px after:shrink-0"
        style={{ scrollbarWidth: 'none' }}
        onTouchStart={pause}
        onPointerDown={pause}
      >
        {events.map(event => (
          <FeaturedCard key={event.id} event={event} onOpen={onOpen} />
        ))}
      </div>
      {/* Pagination dots */}
      <div className="flex justify-center gap-1.5 mt-2">
        {events.map((_, i) => (
          <div
            key={i}
            className={`rounded-full transition-all ${
              i === featuredIndex
                ? 'w-5 h-1.5 bg-[#FF7A00]'
                : 'w-1.5 h-1.5 bg-gray-300 dark:bg-gray-600'
            }`}
          />
        ))}
      </div>
    </>
  );
});

// Enveloppes mémoïsées : `onOpen` est stable (useCallback), donc une carte ne se
// re-rend que si son événement change.
const FeaturedCard = memo(function FeaturedCard({ event, onOpen }: { event: AppEvent; onOpen: (id: string) => void }) {
  return <FeaturedEventCard event={event} onClick={() => onOpen(event.id)} />;
});

const RowCard = memo(function RowCard({ event, onOpen }: { event: AppEvent; onOpen: (id: string) => void }) {
  // deferRender : carte du fil d'accueil → rendu différé tant qu'elle est hors écran
  return <RowEventCard event={event as any} onClick={() => onOpen(event.id)} deferRender />;
});

// ── Main Home component ─────────────────────────────────────────────────────────
export function Home({ userData, onNavigate }: HomeProps) {
  // Callbacks stables passés aux cartes mémoïsées (lisent toujours le dernier onNavigate)
  const onNavigateRef = useRef(onNavigate);
  onNavigateRef.current = onNavigate;
  const navigateStable = useCallback((screen: string, id?: string) => onNavigateRef.current(screen, id), []);
  const openEvent = useCallback((id: string) => onNavigateRef.current('event-details', id), []);
  const { t } = useTranslation();
  const [activeFilter, setActiveFilter] = useState('discover');
  const [showPermissions, setShowPermissions] = useState(false);
  const [hasCheckedPermissions, setHasCheckedPermissions] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // ── En-tête qui se replie au défilement ──────────────────────────────
  const [headerCollapsed, setHeaderCollapsed] = useState(false);
  const headerCollapsedRef = useRef(false);
  const isSearchCollapsed = headerCollapsed && !searchQuery;
  // Panneau recherche + filtres : posé PAR-DESSUS la zone du fil et replié par glissement GPU
  // (translate3d). Avant : animation de hauteur (grid-template-rows) → la zone du fil changeait de
  // taille à chaque image et le navigateur recalculait la mise en page de tout le fil (~14 000 px) :
  // gel de ~600 ms au premier glissé (mesuré sur l'enregistrement Android). La place du panneau est
  // réservée par un espaceur de hauteur FIXE en tête du fil : rien ne change de taille au repli.
  // Hauteur mesurée au montage puis seulement si elle change (ResizeObserver), jamais au défilement.
  const searchPanelRef = useRef<HTMLDivElement>(null);
  const [searchPanelH, setSearchPanelH] = useState(0);
  useLayoutEffect(() => {
    const el = searchPanelRef.current;
    if (!el) return;
    setSearchPanelH(el.offsetHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setSearchPanelH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // AUCUNE lecture de position (scrollTop) : chaque lecture peut forcer une mise en page, et celle
  // faite à chaque image coûtait ~520 ms par passe de défilement (mesuré).
  //  - SENS : déduit du mouvement du doigt (touchstart / touchmove PASSIFS via React) ou de la
  //    molette ; seuls les mouvements surtout verticaux comptent (carrousel / vlogs ignorés) ;
  //  - PRÈS DU HAUT (< 40 px) : marqueur invisible observé par IntersectionObserver → en-tête déplié.
  // Rendu de l'accueil UNIQUEMENT quand l'en-tête change d'état.
  const nearTopRef = useRef(true);
  const feedTopMarkerRef = useRef<HTMLDivElement>(null);
  const touchLast = useRef<{ x: number; y: number } | null>(null);
  const dragAccum = useRef(0); // déplacement vertical cumulé depuis la dernière décision (hystérésis)
  const applyHeaderCollapsed = useCallback((collapsed: boolean) => {
    const next = nearTopRef.current ? false : collapsed;
    if (next !== headerCollapsedRef.current) {
      headerCollapsedRef.current = next;
      setHeaderCollapsed(next);
    }
  }, []);
  // Doigt / molette vers le haut de l'écran = le fil descend → replier ; vers le bas → déplier
  const feedMoved = useCallback((contentDelta: number) => {
    dragAccum.current += contentDelta;
    if (Math.abs(dragAccum.current) < 12) return; // hystérésis : évite les clignotements
    applyHeaderCollapsed(dragAccum.current > 0);
    dragAccum.current = 0;
  }, [applyHeaderCollapsed]);
  const handleFeedTouchStart = useCallback((e: React.TouchEvent) => {
    const t = e.touches[0];
    touchLast.current = t ? { x: t.clientX, y: t.clientY } : null;
    dragAccum.current = 0;
  }, []);
  const handleFeedTouchMove = useCallback((e: React.TouchEvent) => {
    const t = e.touches[0];
    const last = touchLast.current;
    if (!t || !last) return;
    const dx = t.clientX - last.x, dy = t.clientY - last.y;
    touchLast.current = { x: t.clientX, y: t.clientY };
    if (Math.abs(dx) > Math.abs(dy)) return; // glissé horizontal (carrousel, OUT VLOGS, filtres)
    feedMoved(-dy); // le doigt monte (dy < 0) → le contenu descend
  }, [feedMoved]);
  const handleFeedWheel = useCallback((e: React.WheelEvent) => {
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    feedMoved(e.deltaY);
  }, [feedMoved]);
  // Proximité du haut du fil, sans lecture de position
  useEffect(() => {
    const marker = feedTopMarkerRef.current;
    const root = marker?.closest('.ptr__children') ?? null;
    if (!marker || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      const near = entries[entries.length - 1].isIntersecting;
      nearTopRef.current = near;
      if (near) applyHeaderCollapsed(false);
    }, { root, threshold: 0 });
    io.observe(marker);
    return () => io.disconnect();
  }, [applyHeaderCollapsed]);
  // Retour en haut (barre d'état iOS, re-tap sur « Accueil », appui sur l'en-tête) : le panneau
  // recherche + filtres est redéployé tout de suite, sans attendre la fin de l'animation.
  // Le défilement lui-même est fait par requestScrollToTop (pas de preventDefault ici).
  useEffect(() => {
    const onScrollToTop = () => {
      dragAccum.current = 0;
      applyHeaderCollapsed(false);
    };
    window.addEventListener(SCROLL_TO_TOP_EVENT, onScrollToTop);
    return () => window.removeEventListener(SCROLL_TO_TOP_EVENT, onScrollToTop);
  }, [applyHeaderCollapsed]);
  const [playingPageVideoId, setPlayingPageVideoId] = useState<string | null>(null);
  const qc = useQueryClient();
  const isOffline = !useIsOnline();
  const { user } = useAuthStore();

  useEffect(() => {
    if (!hasCheckedPermissions) {
      const requested = localStorage.getItem('letsout_permissions_requested');
      if (!requested) setShowPermissions(true);
      setHasCheckedPermissions(true);
    }
  }, [hasCheckedPermissions]);

  const { data: notifData } = useNotifications();
  const unreadCount = (notifData as any)?.unreadCount ?? 0;

  const queryParams = getTimeFilter(activeFilter);

  const {
    data: eventsData,
    isLoading,
    isError: isEventsError,
    refetch: refetchEvents,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: ['events', 'home', activeFilter],
    queryFn: ({ pageParam = 0 }) =>
      eventsApi.list({ limit: 30, offset: pageParam, ...queryParams }).then(r => r.data),
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((acc, page) => acc + (page?.data?.length || 0), 0);
      return loaded < (lastPage?.total || 0) ? loaded : undefined;
    },
    initialPageParam: 0,
  });

  const { data: pagePostsData } = useQuery({
    queryKey: ['feed', 'pages', user?.id],
    queryFn: () => pagesApi.getFeed({ limit: 20 }),
  });

  const pageVideos: PageVideoItem[] = useMemo(() => {
    if (!pagePostsData) return [];
    return (pagePostsData as any[])
      .filter((p: any) => p.mediaUrls?.some((url: string) => url.match(/\.(mp4|webm|mov|avi)$/i) || url.includes('/video/')))
      .map((p: any) => ({
        id: p.id,
        pageId: p.page?.id || p.pageId,
        videoUrl: p.mediaUrls.find((url: string) => url.match(/\.(mp4|webm|mov|avi)$/i) || url.includes('/video/')),
        content: p.content,
        createdAt: p.createdAt,
        page: p.page || { id: p.pageId, name: 'Page' },
        likesCount: p._count?.likes || 0,
        commentsCount: p._count?.comments || 0,
        hasLiked: false,
      }));
  }, [pagePostsData]);

  // Real user activity data
  const { data: activity } = useQuery({
    queryKey: ['users', 'activity', user?.id],
    queryFn: () => usersApi.getActivity(user!.id),
    enabled: !!user?.id,
    staleTime: 5 * 60 * 1000, // 5 minutes — données peu volatiles
  });

  // Friends count for stats
  const { data: friends } = useQuery({
    queryKey: ['users', 'friends'],
    queryFn: () => usersApi.getFriends(),
    staleTime: 5 * 60 * 1000, // 5 minutes — liste d'amis peu volatile
  });

  const rawEvents = useMemo(() => {
    if (!eventsData) return [];
    return eventsData.pages.flatMap(p => p.data || []).filter(Boolean);
  }, [eventsData]);

  const query = searchQuery.trim().toLowerCase();

  // Local filter layer to guarantee accuracy — mémoïsé : même tableau tant que
  // les données, la recherche et le filtre ne changent pas
  const events = useMemo(() => {
  if (!(query || (activeFilter && activeFilter !== 'discover'))) return rawEvents;
  {
    const now = new Date();

    return rawEvents.filter((ev: any) => {
      // 1. Text search
      if (query !== '') {
        const matchesTitle = ev?.title?.toLowerCase().includes(query);
        const matchesCity = ev?.city?.toLowerCase().includes(query) ?? false;
        const matchesLocation = (ev as any)?.location?.toLowerCase().includes(query) ?? false;
        if (!matchesTitle && !matchesCity && !matchesLocation) return false;
      }

      // 2. Time filter
      if (activeFilter && activeFilter !== 'discover') {
        const start = ev?.startAt ? new Date(ev.startAt) : null;
        if (!start) return false;
        
        if (activeFilter === 'ongoing') {
          // En cours : sans heure de fin, jusqu'à la fin de la journée (règle partagée)
          return isEventLive(ev, now);
        } else if (activeFilter === 'tonight') {
          const todayEvening = new Date(now); todayEvening.setHours(18, 0, 0, 0);
          const tomorrowMorning = new Date(now); tomorrowMorning.setDate(now.getDate() + 1); tomorrowMorning.setHours(6, 0, 0, 0);
          return start >= todayEvening && start <= tomorrowMorning;
        } else if (activeFilter === 'tomorrow') {
          const tom = new Date(now); tom.setDate(now.getDate() + 1); tom.setHours(0, 0, 0, 0);
          const dayAfter = new Date(tom); dayAfter.setDate(tom.getDate() + 1);
          return start >= tom && start <= dayAfter;
        } else if (activeFilter === 'weekend') {
          const dow = now.getDay();
          const daysToSat = (6 - dow + 7) % 7 || 7;
          const sat = new Date(now); sat.setDate(now.getDate() + daysToSat); sat.setHours(0, 0, 0, 0);
          const sun = new Date(sat); sun.setDate(sat.getDate() + 1); sun.setHours(23, 59, 59, 999);
          if (start < sat || start > sun) return false;
        }
      }
      
      return true;
    });
  }
  }, [rawEvents, query, activeFilter]);

  // "À ne pas manquer" = top 6 by featured score (défilement auto géré par FeaturedCarousel)
  const featuredEvents = useMemo(() => sortFeaturedEvents(events).slice(0, 6), [events]);

  // "Populaires" = sorted by attendee count (independent list, no deduplication)
  const popularEvents = useMemo(() => sortPopularEvents(events), [events]);

  // Mix feed items: popular events + page posts
  const mixedFeed: Array<{ type: 'event', data: AppEvent } | { type: 'post', data: PagePost & { page: any } }> = useMemo(() => {
    const mixed = [...popularEvents];
    if (pagePostsData && activeFilter === 'discover' && !query) {
      // Interleave page posts logic: every 3 events, insert a post
      const posts = [...pagePostsData];
      let eventIdx = 0;
      let postIdx = 0;
      const result: Array<{ type: 'event', data: AppEvent } | { type: 'post', data: PagePost & { page: any } }> = [];
      while (eventIdx < mixed.length || postIdx < posts.length) {
        // Add up to 3 events
        for (let i = 0; i < 3 && eventIdx < mixed.length; i++) {
          result.push({ type: 'event', data: mixed[eventIdx++] });
        }
        // Add 1 post
        if (postIdx < posts.length) {
          result.push({ type: 'post', data: posts[postIdx++] });
        }
      }
      return result;
    }
    return mixed.map(e => ({ type: 'event', data: e }));
  }, [popularEvents, pagePostsData, activeFilter, query]);

  // Liste du fil mémoïsée : le pliage/dépliage de l'en-tête au défilement (applyHeaderCollapsed →
  // setHeaderCollapsed) re-rend Home, mais ne reconstruit plus les ~60 cartes du fil.
  // Callbacks stables (openEvent, navigateStable, setter d'état) → recalcul seulement si le fil change.
  const feedList = useMemo(() => mixedFeed.map((item, idx) => (
    item.type === 'event' ? (
      <RowCard key={`evt-${item.data.id}-${idx}`} event={item.data as AppEvent} onOpen={openEvent} />
    ) : (
      <PagePostCard
        key={`post-${item.data.id}-${idx}`}
        post={item.data}
        onNavigate={navigateStable}
        onOpenVideo={setPlayingPageVideoId}
      />
    )
  )), [mixedFeed, openEvent, navigateStable]);

  // Real stats
  const now = new Date();
  const weekStart = new Date(now); weekStart.setDate(now.getDate() - now.getDay()); weekStart.setHours(0,0,0,0);
  const weekEnd = new Date(weekStart); weekEnd.setDate(weekStart.getDate() + 7);
  const allJoined: any[] = activity?.joinedEvents || [];
  const eventsThisWeek = events.filter((e: any) => {
    if (!e?.startAt) return false;
    const s = new Date(e.startAt);
    return s >= weekStart && s <= weekEnd;
  }).length;
  const joinedCount = allJoined.length;
  const friendsCount = friends?.length ?? (user?.profile?.followersCount ?? 0);
  const { data: myProfile } = useQuery({
    queryKey: ['public-profile', user?.profile?.username],
    queryFn: async () => {
      const { data } = await apiClient.get(`/users/${user?.profile?.username}`);
      return data;
    },
    enabled: !!user?.profile?.username,
    staleTime: 5 * 60 * 1000, // 5 minutes — profil peu volatile
  });

  const ratingStr = myProfile?.detailedStats?.rating?.toFixed(1) ?? '0.0';
  const rating = parseFloat(ratingStr);
  const showSpinner = isLoading && rawEvents.length === 0 && !isOffline;

  const emptyStateLabel = (() => {
    switch (activeFilter) {
      case 'ongoing':  return t('home.emptyStates.ongoing');
      case 'tonight':  return t('home.emptyStates.tonight');
      case 'tomorrow': return t('home.emptyStates.tomorrow');
      case 'weekend':  return t('home.emptyStates.weekend');
      default:         return t('home.emptyStates.default');
    }
  })();

  const observerRef = useRef<IntersectionObserver | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!bottomRef.current) return;
    observerRef.current = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting && hasNextPage && !isFetchingNextPage) fetchNextPage();
    });
    observerRef.current.observe(bottomRef.current);
    return () => observerRef.current?.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const displayName = user?.profile?.displayName?.split(' ')[0]
    || userData?.firstName?.split(' ')[0]
    || i18n.t('home.you');
  const avatarUrl = user?.profile?.avatarUrl;
  const [viewAll, setViewAll] = useState<'featured' | 'popular' | null>(null);

  const handleRefresh = async () => {
    if (!isOffline) {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['events'] }),
        qc.invalidateQueries({ queryKey: ['feed', 'pages'] })
      ]);
    }
  };

  if (viewAll) {
    const listEvents = viewAll === 'featured' ? featuredEvents : popularEvents;
    const title = viewAll === 'featured' ? t('home.sections.featured') : t('home.sections.popular');
    
    return (
      <div className="w-full h-full flex flex-col bg-white dark:bg-black">
        {/* Header */}
        <div className="px-4 pt-safe-4 pt-4 pb-3 flex items-center gap-3 bg-white dark:bg-black z-10 sticky top-0 border-b border-gray-100 dark:border-gray-800">
          <button onClick={() => setViewAll(null)} className="w-10 h-10 bg-gray-100 dark:bg-[#2A2A2A] rounded-full flex items-center justify-center active:scale-95 transition-transform">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M15 18l-6-6 6-6" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
          </button>
          <h1 className="text-xl font-bold text-gray-900 dark:text-white">{title}</h1>
        </div>
        
        {/* List */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4" style={{ scrollbarWidth: 'none' }}>
          {listEvents.map(event => (
            <RowEventCard
              key={event.id}
              event={event}
              onClick={() => onNavigate('event-details', event.id)}
            />
          ))}
          {listEvents.length === 0 && (
            <p className="text-center text-gray-500 py-10">{t('home.emptyStates.default')}</p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="w-full h-full flex flex-col bg-white dark:bg-black overflow-hidden">
      {/* ── Fixed Header (ligne avatar / salutation / notifications / scan) ── */}
      <div className="bg-white dark:bg-black flex-shrink-0">
        {/* Row 1: Avatar + greeting + notif + scan */}
        <div className="flex items-center gap-2.5 mb-2 px-4 pt-safe-3 pt-3">
          <button onClick={() => onNavigate('profile')} className="w-11 h-11 rounded-full overflow-hidden border-2 border-[#FF7A00] shrink-0 active:opacity-70 transition-opacity">
            {avatarUrl ? (
              <img src={optimizeImageUrl(avatarUrl, 44)} alt="Avatar" decoding="async" className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full bg-gradient-to-br from-[#FF7A00] to-[#E56A00] flex items-center justify-center text-white text-lg font-bold">
                {displayName.charAt(0).toUpperCase()}
              </div>
            )}
          </button>

          {/* Appui sur la salutation (zone du titre) = retour en haut du fil */}
          <div className="flex-1 min-w-0 cursor-pointer" onClick={requestScrollToTop}>
            <h1 className="text-[15px] font-bold text-gray-900 dark:text-white leading-tight truncate">
              {t('home.header.welcome', { name: displayName })}
            </h1>
            <p className="text-[11px] text-gray-500 dark:text-gray-400 font-medium truncate">
              {t('home.header.readyFor')} <span className="text-[#FF7A00] font-semibold">{t('home.header.newExperiences')}</span>{t('home.header.readyForEnd')}
            </p>
          </div>

          <button
            onClick={() => onNavigate('notifications')}
            className="w-10 h-10 flex items-center justify-center active:opacity-70 transition-opacity"
          >
            <NotificationIconWithBadge unreadCount={unreadCount} className="w-7 h-7 text-gray-900 dark:text-white" />
          </button>

          <button
            onClick={() => onNavigate('scan-qr')}
            className="w-10 h-10 bg-[#FF7A00] rounded-[12px] flex items-center justify-center active:scale-95 transition-transform shadow-md"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              <rect x="7" y="7" width="4" height="4" rx="0.5" stroke="white" strokeWidth="2"/>
              <rect x="13" y="7" width="4" height="4" rx="0.5" stroke="white" strokeWidth="2"/>
              <rect x="7" y="13" width="4" height="4" rx="0.5" stroke="white" strokeWidth="2"/>
              <path d="M13 13h1M17 13v1M13 17h4v-2" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>
        </div>

      </div>

      {/* ── Zone du fil : taille FIXE (ne change jamais au repli du panneau) ── */}
      <div
        className="relative flex-1 min-h-0 flex flex-col overflow-hidden"
        style={{ ['--home-search-h' as string]: `${searchPanelH}px` } as React.CSSProperties}
      >
        {/* Search bar + Filter chips — PAR-DESSUS le fil ; repliés par glissement vers le haut quand on
            fait défiler vers le bas, réaffichés dès qu'on remonte. Jamais repliés pendant une recherche.
            overflow-hidden de la zone : le panneau disparaît proprement derrière son bord supérieur. */}
        <div
          ref={searchPanelRef}
          className="absolute inset-x-0 top-0 z-30 bg-white dark:bg-black transition-transform duration-200 ease-out"
          style={{
            transform: isSearchCollapsed ? 'translate3d(0, -100%, 0)' : 'translate3d(0, 0, 0)',
            pointerEvents: isSearchCollapsed ? 'none' : undefined,
          }}
          aria-hidden={isSearchCollapsed || undefined}
        >
        <div className="px-4 pb-2">
          <div
            className="w-full flex items-center gap-3 px-4 bg-gray-100 dark:bg-[#1A1A1A] rounded-full text-left mb-2 transition-colors focus-within:ring-2 focus-within:ring-[#FF7A00]/50"
            style={{ height: 'clamp(36px, 5vh, 44px)' }}
          >
            <Search01Icon className="w-4 h-4 text-gray-400 flex-shrink-0" strokeWidth={1.5} />
            <input
              type="text"
              placeholder={t('home.search.placeholder')}
              className="flex-1 text-[16px] text-gray-900 dark:text-white bg-transparent outline-none truncate placeholder:text-gray-400"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button onClick={() => setSearchQuery('')} className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6L6 18M6 6l12 12" strokeLinecap="round" strokeLinejoin="round"/></svg>
              </button>
            )}
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1" style={{ scrollbarWidth: 'none' }}>
            {[
              { key: 'discover', icon: '✦' },
              { key: 'ongoing',  icon: '●' },
              { key: 'tonight',  icon: '🌙' },
              { key: 'tomorrow', icon: '📅' },
              { key: 'weekend',  icon: '🎉' },
            ].map((f) => {
              const isActive = activeFilter === f.key;
              return (
                <button
                  key={f.key}
                  onClick={() => { hapticFeedback.impact(); setActiveFilter(f.key); }}
                  className={`shrink-0 flex items-center gap-1 px-3 py-1.5 rounded-full text-[12px] font-semibold transition-all active:scale-95 whitespace-nowrap ${
                    isActive
                      ? 'bg-[#FF7A00] text-white shadow-sm'
                      : 'bg-gray-100 dark:bg-[#1A1A1A] text-gray-600 dark:text-gray-400'
                  }`}
                >
                  <span className="text-[12px]">{f.icon}</span>
                  {t(`home.timeFilters.${f.key}`)}
                </button>
              );
            })}
          </div>
        </div>
        </div>

      {/* ── Scrollable content ── (le défilement réel a lieu dans un enfant : capture)
          isolation : le contenu du fil (boutons vidéo, menus…) reste SOUS le panneau de recherche. */}
      <div
        className="flex-1 overflow-y-auto"
        style={{ scrollbarWidth: 'none', isolation: 'isolate' }}
        onTouchStart={handleFeedTouchStart}
        onTouchMove={handleFeedTouchMove}
        onWheel={handleFeedWheel}
      >
        <PullToRefresh className="home-ptr" onRefresh={handleRefresh} isPullable={!isOffline} pullingContent="" refreshingContent={<div className="p-4 text-center text-gray-400 text-sm">{t('home.refreshing')}</div>}>
          <div className="pb-28">
            {/* Marqueur « près du haut » (40 px) dans un conteneur de hauteur nulle : n'occupe aucune
                place et ne décale rien ; observé par IntersectionObserver pour l'en-tête. */}
            <div aria-hidden="true" style={{ position: 'relative', height: 0 }}>
              <div ref={feedTopMarkerRef} style={{ position: 'absolute', top: 0, left: 0, width: 1, height: 40, pointerEvents: 'none' }} />
            </div>
            {/* Place réservée au panneau de recherche (hauteur FIXE, défile avec le fil) */}
            <div aria-hidden="true" style={{ height: 'var(--home-search-h, 0px)' }} />

            {showSpinner && (
              <div className="flex justify-center py-16">
                <Loader2 className="w-7 h-7 animate-spin text-[#FF7A00]" />
              </div>
            )}

            {/* Offline state */}
            {isOffline && rawEvents.length === 0 && !showSpinner && (
              <div className="flex flex-col items-center justify-center py-20 px-8 text-center gap-4">
                <div className="w-16 h-16 rounded-full bg-orange-50 flex items-center justify-center">
                  <WifiOff className="w-8 h-8 text-[#FF7A00]" />
                </div>
                <div>
                  <p className="font-bold text-gray-800 dark:text-gray-200 text-base mb-1">{t('home.offline.title')}</p>
                  <p className="text-sm text-gray-500 dark:text-gray-400">{t('home.offline.subtitle')}</p>
                </div>
                <button
                  onClick={() => qc.refetchQueries({ queryKey: ['events'] })}
                  className="mt-2 flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#FF7A00] text-white text-sm font-semibold active:scale-95 transition-transform"
                >
                  <RefreshCw className="w-4 h-4" />
                  {t('home.offline.retry')}
                </button>
              </div>
            )}

            {!showSpinner && !isOffline && (
              <>
                {/* ── Orange Stats Banner ── */}
                <div className="pt-1">
                  <StatsBanner
                    eventsThisWeek={eventsThisWeek}
                    friendsCount={friendsCount}
                    joinedCount={joinedCount}
                    rating={rating}
                  />
                </div>

                {/* ── À ne pas manquer ── */}
                <div className="mb-3">
                  <div className="flex items-center justify-between px-4 mb-3">
                    <h2 className="text-[17px] font-bold text-gray-900 dark:text-white">{t('home.sections.featured')}</h2>
                    <button onClick={() => setViewAll('featured')} className="text-[13px] font-semibold text-[#FF7A00]">{t('home.sections.seeAll')}</button>
                  </div>

                  {isLoading ? (
                    <div className="flex gap-4 overflow-x-auto px-4 pb-2 after:content-[''] after:w-px after:shrink-0" style={{ scrollbarWidth: 'none' }}>
                      {[1, 2, 3].map(i => <FeaturedSkeleton key={i} />)}
                    </div>
                  ) : featuredEvents.length > 0 ? (
                    <FeaturedCarousel events={featuredEvents} onOpen={openEvent} />
                  ) : null}
                </div>

                {/* ── OUT VLOGS ── */}
                <EventMediaFeed />

                {/* ── Événements populaires ── */}
                <div className="pt-1 pb-1">
                  <div className="flex items-center justify-between px-4 mb-3">
                    <h2 className="text-[17px] font-bold text-gray-900 dark:text-white">{t('home.sections.popular')}</h2>
                    <button onClick={() => setViewAll('popular')} className="text-[13px] font-semibold text-[#FF7A00]">{t('home.sections.seeAll')}</button>
                  </div>

                  {isLoading && mixedFeed.length === 0 ? (
                    <div className="px-4 space-y-3">
                      {[1, 2, 3].map(i => <EventCardSkeleton key={i} />)}
                    </div>
                  ) : isEventsError && mixedFeed.length === 0 ? (
                    <ErrorRetryState onRetry={() => refetchEvents()} />
                  ) : mixedFeed.length === 0 ? (
                    <div className="flex flex-col items-center py-14 gap-3 text-center px-8">
                      <div className="w-14 h-14 rounded-full bg-gray-100 dark:bg-[#2a2a2a] flex items-center justify-center text-2xl">📭</div>
                      <p className="text-sm font-semibold text-gray-600 dark:text-gray-300">{emptyStateLabel}</p>
                      <p className="text-xs text-gray-400">{t('home.emptyStates.tryAnother')}</p>
                    </div>
                  ) : (
                    <div className="px-4 space-y-3">
                      {feedList}
                    </div>
                  )}

                  {/* Infinite scroll trigger */}
                  <div ref={bottomRef} className="h-10 mt-4 flex items-center justify-center">
                    {isFetchingNextPage && <Loader2 className="w-6 h-6 animate-spin text-gray-400" />}
                  </div>
                </div>
              </>
            )}
          </div>
        </PullToRefresh>
      </div>
      </div>

      {/* Raccourci OUT RADAR (masqué pendant la lecture d'une vidéo plein écran) */}
      {!playingPageVideoId && <RadarFab />}

      {showPermissions && (
        <PermissionsRequest onComplete={() => setShowPermissions(false)} />
      )}

      {playingPageVideoId && (
        <PageVideoPlayerModal
          videos={pageVideos}
          initialVideoId={playingPageVideoId}
          onClose={() => setPlayingPageVideoId(null)}
        />
      )}
    </div>
  );
}
