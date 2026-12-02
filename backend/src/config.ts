import { z } from 'zod'

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const config = z.object({
    DATABASE_URL: z.string().url().refine(value => ['postgres:', 'postgresql:'].includes(new URL(value).protocol)),
    APP_ORIGIN: z.string().url().refine(value => new URL(value).origin === value),
    PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  }).parse(env)
  if (config.NODE_ENV === 'production' && !config.APP_ORIGIN.startsWith('https://')) {
    throw new Error('APP_ORIGIN debe usar HTTPS en producción')
  }
  return config
}
