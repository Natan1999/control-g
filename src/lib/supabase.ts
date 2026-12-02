import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://controlg2.dran.cloud'
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || ''

if (!supabaseAnonKey && import.meta.env.DEV) {
  console.warn('VITE_SUPABASE_ANON_KEY no está configurada. El backend no estará disponible.')
}

const nativeMode = import.meta.env?.VITE_CONTROL_G_BACKEND === 'native'
// An explicitly native build must never initialize a legacy session or send
// an unsupported operation to the old database, even through a direct import.
export const supabase = nativeMode ? new Proxy({} as ReturnType<typeof createClient>, {
  get() { throw new Error('Este módulo aún no está habilitado en el backend propio.') },
}) : createClient(supabaseUrl, supabaseAnonKey || 'missing-anon-key', {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    storageKey: 'control-g-supabase-auth',
  },
  global: {
    headers: { 'x-client-info': 'control-g/2.0' },
  },
})

export const SUPABASE_URL = supabaseUrl

export default supabase
