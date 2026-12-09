/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 'ios' pour le build destiné à l'App Store (workflow iOS) ; absent pour Android / Web */
  readonly VITE_TARGET_PLATFORM?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
