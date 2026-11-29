import { defineConfig } from 'vite'
import path from 'path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'

function figmaAssetResolver() {
  return {
    name: 'figma-asset-resolver',
    resolveId(id) {
      if (id.startsWith('figma:asset/')) {
        const filename = id.replace('figma:asset/', '')
        return path.resolve(__dirname, 'src/assets', filename)
      }
    },
  }
}

export default defineConfig({
  plugins: [
    figmaAssetResolver(),
    // The React and Tailwind plugins are both required for Make, even if
    // Tailwind is not being actively used – do not remove them
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      // Alias @ to the src directory
      '@': path.resolve(__dirname, './src'),
    },
  },

  // File types to support raw imports. Never add .css, .tsx, or .ts files to this.
  assetsInclude: ['**/*.svg', '**/*.csv'],

  // Server configuration for network access
  server: {
    host: '0.0.0.0', // Listen on all network interfaces
    port: 3000,
    strictPort: false, // Use next available port if 3000 is busy
    middlewareMode: false,
    // Enable CORS for network requests
    cors: true,
  },

  // Optimize for network access
  build: {
    // Generate proper source maps for debugging
    sourcemap: false,
    // Optimize chunk splitting
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom'],
          'router': ['react-router'],
          // lucide-react n'est PAS regroupé ici : chaque écran embarque seulement ses icônes
          // (sinon toutes les icônes de l'app étaient téléchargées au démarrage).
          'ui-vendor': ['sonner'],
          // Firebase (connexion Google / téléphone) : fichier séparé, téléchargé
          // seulement par les écrans qui l'importent (Login, Signup, mot de passe…)
          'firebase': ['firebase/app', 'firebase/auth', 'firebase/app-check'],
        },
      },
    },
  },
})
