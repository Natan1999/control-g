/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string
  readonly VITE_SUPABASE_ANON_KEY: string
  readonly VITE_CONTROL_G_BACKEND?: 'legacy' | 'native'
  readonly VITE_CONTROL_G_NATIVE_API_URL?: string
  readonly VITE_CONTROL_G_NATIVE_QA?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
