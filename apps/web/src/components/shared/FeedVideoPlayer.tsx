import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Play, Pause, Volume2, VolumeX, Maximize, Minimize } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface FeedVideoPlayerProps {
  src: string;
  poster?: string;
  className?: string;
  maxHeight?: string;
  objectFit?: 'cover' | 'contain';
  /** « Agrandir » : reçoit la position de lecture (s) pour reprendre au même endroit */
  onExpand?: (currentTime: number) => void;
  /** Lecture automatique (son coupé) quand la vidéo arrive à l'écran — désactivée dans le chat */
  autoPlayInView?: boolean;
}

function formatTime(seconds: number): string {
  if (isNaN(seconds) || seconds < 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

// Shared mute preference across feed videos during a session (like FB/Instagram)
let globalIsMuted = true;

export function FeedVideoPlayer({
  src,
  poster,
  className = '',
  maxHeight = '280px',
  objectFit = 'cover',
  onExpand,
  autoPlayInView = true,
}: FeedVideoPlayerProps) {
  const { t } = useTranslation();
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const userPausedRef = useRef(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(globalIsMuted);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [showControls, setShowControls] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const controlsTimeoutRef = useRef<any>(null);
  // Chargement différé : AUCUNE donnée vidéo tant que le lecteur est loin de l'écran.
  // Avant : preload="auto" sur chaque vidéo du fil → les 17 vidéos de l'accueil se téléchargeaient
  // entièrement dès l'ouverture. Ici : pas de `src` avant ~1,5 écran de distance, puis seulement
  // les métadonnées ; le téléchargement complet ne commence qu'à la lecture.
  const [shouldLoad, setShouldLoad] = useState(false);
  const wantPlayRef = useRef(false); // lecture demandée avant que la source soit attachée

  // Auto-generate Cloudinary poster if available and poster not explicitly provided,
  // with a transparent 1x1 gif fallback to completely suppress the native Android black play watermark
  const realPoster =
    poster ||
    (src.includes('cloudinary.com') && src.includes('/video/upload/')
      ? src.replace('/upload/', '/upload/so_auto/').replace(/\.(mp4|webm|mov|avi)$/i, '.jpg')
      : null);
  const derivedPoster =
    realPoster || 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

  // Géométrie figée (iOS / WebKit) : avant, la hauteur du lecteur venait de la taille
  // intrinsèque de <video>. Sur WebKit, quand la lecture démarre, le poster est masqué et,
  // tant que la 1re image n'est pas décodée, la taille intrinsèque retombe à la valeur par
  // défaut (300×150) → le lecteur rétrécit sur fond noir puis reprend sa taille.
  // On fixe donc le ratio (lu sur le poster, puis confirmé par les métadonnées) et la vidéo
  // remplit le cadre en absolu : sa taille intrinsèque n'influence plus la mise en page.
  const [ratio, setRatio] = useState<number | null>(null);
  useEffect(() => {
    if (!realPoster) return;
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth > 1 && img.naturalHeight > 1) {
        setRatio((r) => r ?? img.naturalWidth / img.naturalHeight);
      }
    };
    img.src = realPoster;
    return () => { img.onload = null; };
  }, [realPoster]);

  // Pause all other videos on the page when this video starts playing
  const pauseOtherVideos = useCallback(() => {
    document.querySelectorAll('video').forEach((v) => {
      if (v !== videoRef.current && !v.paused) {
        v.pause();
      }
    });
  }, []);

  const handlePlay = () => {
    setIsPlaying(true);
    pauseOtherVideos();
  };

  const handlePause = () => {
    setIsPlaying(false);
  };

  const triggerControlsVisibility = () => {
    setShowControls(true);
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    controlsTimeoutRef.current = setTimeout(() => {
      setShowControls(false);
    }, 2800);
  };

  const togglePlay = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const video = videoRef.current;
    if (!video) return;

    if (video.paused) {
      userPausedRef.current = false;
      pauseOtherVideos();
      if (!shouldLoad) { wantPlayRef.current = true; setShouldLoad(true); }
      else video.play().catch(() => {});
    } else {
      userPausedRef.current = true;
      video.pause();
    }
    triggerControlsVisibility();
  };

  const toggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    const video = videoRef.current;
    if (!video) return;
    const nextMuted = !video.muted;
    video.muted = nextMuted;
    setIsMuted(nextMuted);
    globalIsMuted = nextMuted;
    triggerControlsVisibility();
  };

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    setCurrentTime(video.currentTime);
  };

  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video) return;
    setDuration(video.duration || 0);
    // Vraies dimensions de la vidéo (jamais le 300×150 transitoire : loadedmetadata les fournit)
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      setRatio(video.videoWidth / video.videoHeight);
    }
  };

  // Lecture demandée (toucher ou arrivée à l'écran) AVANT que la source soit attachée : on lance
  // play() juste après l'attache. (iOS ignore souvent preload="metadata" et ne charge rien avant
  // play() : attendre `loadedmetadata` bloquerait la vidéo.)
  useEffect(() => {
    const video = videoRef.current;
    if (!shouldLoad || !video || !wantPlayRef.current) return;
    wantPlayRef.current = false;
    video.muted = globalIsMuted;
    video.play().catch(() => {
      if (!video.muted) { video.muted = true; setIsMuted(true); globalIsMuted = true; video.play().catch(() => {}); }
    });
  }, [shouldLoad]);

  // Attache la source quand le lecteur approche de l'écran (une seule fois)
  useEffect(() => {
    if (shouldLoad) return;
    const container = containerRef.current;
    if (!container) return;
    if (typeof IntersectionObserver === 'undefined') { setShouldLoad(true); return; }
    const near = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) { setShouldLoad(true); near.disconnect(); } },
      { rootMargin: '150% 0px' }
    );
    near.observe(container);
    return () => near.disconnect();
  }, [shouldLoad]);

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    e.stopPropagation();
    const video = videoRef.current;
    if (!video) return;
    const time = parseFloat(e.target.value);
    video.currentTime = time;
    setCurrentTime(time);
    triggerControlsVisibility();
  };

  const toggleFullscreen = (e: React.MouseEvent) => {
    e.stopPropagation();
    const container = containerRef.current;
    if (!container) return;

    if (!document.fullscreenElement) {
      if (container.requestFullscreen) {
        container.requestFullscreen().then(() => setIsFullscreen(true)).catch(() => {});
      } else if ((videoRef.current as any)?.webkitEnterFullscreen) {
        (videoRef.current as any).webkitEnterFullscreen();
      }
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen().then(() => setIsFullscreen(false)).catch(() => {});
      }
    }
  };

  // Autoplay when scrolling into view and auto-pause when scrolled away (like FB / Twitter)
  useEffect(() => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container || !video) return;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.55) {
            // Video is in focus in the viewport: autoplay if user hasn't explicitly clicked pause
            if (autoPlayInView && !userPausedRef.current && video.paused) {
              pauseOtherVideos();
              video.muted = globalIsMuted;
              setIsMuted(globalIsMuted);
              // Source pas encore attachée : la lecture partira dès les métadonnées reçues
              if (!video.getAttribute('src')) { wantPlayRef.current = true; setShouldLoad(true); return; }
              video.play().catch(() => {
                // If browser blocks unmuted autoplay without prior interaction, fallback to muted autoplay
                if (!video.muted) {
                  video.muted = true;
                  setIsMuted(true);
                  globalIsMuted = true;
                  video.play().catch(() => {});
                }
              });
            }
          } else if (!entry.isIntersecting || entry.intersectionRatio < 0.35) {
            // Scrolled away: pause video
            wantPlayRef.current = false;
            if (!video.paused) {
              video.pause();
            }
            // Reset manual pause flag so next time user scrolls here it can autoplay again
            userPausedRef.current = false;
          }
        });
      },
      { threshold: [0, 0.25, 0.35, 0.55, 0.75] }
    );

    observer.observe(container);
    return () => {
      observer.disconnect();
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    };
  }, [pauseOtherVideos, autoPlayInView]);

  // Listen for fullscreen change
  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  const progressPercent = duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <div
      ref={containerRef}
      className={`relative w-full bg-black overflow-hidden select-none group cursor-pointer ${className}`}
      style={{
        maxHeight: isFullscreen ? '100vh' : maxHeight,
        // Hauteur = largeur / ratio, plafonnée par maxHeight (même rendu qu'avant, mais stable)
        aspectRatio: isFullscreen ? undefined : String(ratio ?? 16 / 9),
        height: isFullscreen ? '100vh' : undefined,
      }}
      onClick={(e) => {
        e.stopPropagation();
        togglePlay(e);
      }}
      onMouseMove={triggerControlsVisibility}
      onTouchStart={triggerControlsVisibility}
    >
      {/* Poster en image sous la vidéo : sur iOS, entre play() et la 1re image décodée,
          la vidéo est vide → on voit ce poster au lieu d'un flash noir. */}
      {realPoster && (
        <img
          src={realPoster}
          alt=""
          aria-hidden="true"
          draggable={false}
          className={`absolute inset-0 w-full h-full pointer-events-none ${
            objectFit === 'cover' ? 'object-cover' : 'object-contain'
          }`}
        />
      )}
      <video
        ref={videoRef}
        src={shouldLoad ? src : undefined}
        poster={derivedPoster}
        controls={false}
        loop
        muted={isMuted}
        playsInline
        webkit-playsinline="true"
        x5-playsinline="true"
        disablePictureInPicture
        preload={shouldLoad ? 'metadata' : 'none'}
        onPlay={handlePlay}
        onPause={handlePause}
        onTimeUpdate={handleTimeUpdate}
        onLoadedMetadata={handleLoadedMetadata}
        className={`absolute inset-0 w-full h-full ${
          objectFit === 'cover' ? 'object-cover' : 'object-contain'
        }`}
      />

      {/* Center Play Button Overlay (visible when paused) */}
      {!isPlaying && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
          <div className="w-13 h-13 sm:w-14 sm:h-14 rounded-full bg-black/70 flex items-center justify-center text-white border border-white/20 shadow-xl transition-transform transform scale-100 group-hover:scale-105">
            <Play className="w-6 h-6 sm:w-7 sm:h-7 fill-white ml-0.5" />
          </div>
        </div>
      )}

      {/* Floating Sound Toggle Button (Instagram / Twitter / Facebook style) */}
      <button
        type="button"
        onClick={toggleMute}
        className="absolute top-2.5 left-2.5 z-20 w-8 h-8 rounded-full bg-black/70 border border-white/20 text-white flex items-center justify-center hover:bg-black/80 active:scale-90 transition-all shadow-md"
        title={isMuted ? t('feedVideo.unmute') : t('feedVideo.mute')}
        aria-label={isMuted ? t('feedVideo.unmute') : t('feedVideo.mute')}
      >
        {isMuted ? (
          <VolumeX className="w-4 h-4 text-white" />
        ) : (
          <Volume2 className="w-4 h-4 text-white" />
        )}
      </button>

      {/* Bottom Controls Bar (Visible when paused, or temporarily on tap/hover when playing) */}
      <div
        className={`absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-3 pt-6 pb-2.5 flex flex-col gap-1.5 transition-opacity duration-200 z-10 ${
          !isPlaying || showControls ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        onClick={(e) => {
          e.stopPropagation();
          // Le 1er toucher affiche cette barre : sans ceci, un appui en bas de la vidéo tombait sur
          // la barre et ne mettait pas en pause. Hors bouton / curseur : pause / lecture.
          if (!(e.target as Element).closest('button, a, input')) togglePlay();
        }}
      >
        {/* Scrubber track */}
        <div className="relative w-full flex items-center h-3 cursor-pointer group/bar">
          <div className="w-full h-1 bg-white/30 rounded-full overflow-hidden">
            <div
              className="h-full bg-[#FF7A00] rounded-full transition-all duration-100"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <input
            type="range"
            min={0}
            max={duration || 100}
            step={0.1}
            value={currentTime}
            onChange={handleSeek}
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          />
        </div>

        {/* Action icons row */}
        <div className="flex items-center justify-between text-white text-xs">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={togglePlay}
              className="p-1 hover:text-[#FF7A00] transition-colors active:scale-90"
              title={isPlaying ? t('feedVideo.pause') : t('feedVideo.play')}
              aria-label={isPlaying ? t('feedVideo.pause') : t('feedVideo.play')}
            >
              {isPlaying ? (
                <Pause className="w-4 h-4 fill-white text-white" />
              ) : (
                <Play className="w-4 h-4 fill-white text-white ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={toggleMute}
              className="p-1 hover:text-[#FF7A00] transition-colors active:scale-90"
              title={isMuted ? t('feedVideo.unmute') : t('feedVideo.mute')}
        aria-label={isMuted ? t('feedVideo.unmute') : t('feedVideo.mute')}
            >
              {isMuted ? (
                <VolumeX className="w-4 h-4" />
              ) : (
                <Volume2 className="w-4 h-4" />
              )}
            </button>

            <span className="text-[11px] font-medium text-white/90 font-mono tracking-tight select-none">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                if (onExpand) {
                  e.stopPropagation();
                  if (videoRef.current && !videoRef.current.paused) {
                    videoRef.current.pause();
                  }
                  onExpand(videoRef.current?.currentTime ?? 0);
                } else {
                  toggleFullscreen(e);
                }
              }}
              className="p-1 hover:text-[#FF7A00] transition-colors active:scale-90 flex items-center gap-1"
              title={onExpand ? t('feedVideo.expandFull') : isFullscreen ? t('feedVideo.exitFullscreen') : t('feedVideo.fullscreen')}
              aria-label={onExpand ? t('feedVideo.expandFull') : isFullscreen ? t('feedVideo.exitFullscreen') : t('feedVideo.fullscreen')}
            >
              {isFullscreen ? (
                <Minimize className="w-4 h-4" />
              ) : (
                <Maximize className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Bouton « agrandir » flottant (icône seule ; libellé pour les lecteurs d'écran) */}
      {onExpand && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (videoRef.current && !videoRef.current.paused) videoRef.current.pause();
            onExpand(videoRef.current?.currentTime ?? 0);
          }}
          title={t('feedVideo.expandFull')}
          aria-label={t('feedVideo.expandFull')}
          className="absolute top-2.5 right-2.5 z-20 !min-w-0 !min-h-0 w-8 h-8 rounded-full bg-black/70 border border-white/20 text-white flex items-center justify-center active:scale-95 transition-all shadow-md hover:bg-black/80 after:absolute after:-inset-1.5 after:content-['']"
        >
          <Maximize className="w-4 h-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
