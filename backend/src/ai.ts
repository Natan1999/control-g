import type { Pool } from 'pg'

interface AiInput {entityId:string;provider:'gemini'|'openai'|'openrouter';[key:string]:unknown}
type Parsed={success:true;data:AiInput}|{success:false}
export interface NativeAiService {
  providers():string[]
  parse(input:unknown):Parsed
  reserveLocal(userId:string):()=>void
  reserveQuota(digest:Buffer,entityId:string):Promise<boolean>
  generate(input:AiInput):Promise<Record<string,unknown>>
  message(code:string):string
}

export async function createNativeAi(pool:Pool,env:NodeJS.ProcessEnv=process.env):Promise<NativeAiService> {
  // Resolve the identical tested provider and form-schema modules from the
  // monorepo, without importing the legacy Vercel/Supabase request handler.
  const shared=new URL('../../../shared/',import.meta.url)
  const engine=await import(new URL('ai-provider-engine.mjs',shared).href)
  const schema=await import(new URL('ai-form.mjs',shared).href)
  const limiter=engine.createAiLimiter()
  return {
    providers:()=>schema.AI_PROVIDERS.filter((provider:string)=>Boolean(engine.providerKey(provider,env))),
    parse:input=>schema.aiRequestSchema.safeParse(input),
    reserveLocal:userId=>limiter(userId),
    async reserveQuota(digest,entityId) {
      try {
        const result=await pool.query<{allowed:boolean}>('SELECT control_auth.reserve_form_ai($1,$2) AS allowed',[digest,entityId])
        return result.rows[0]?.allowed===true
      } catch(error) {
        const message=error instanceof Error?error.message:''
        if(message==='AI_RATE_LIMITED') throw engine.error('RATE_LIMITED',429)
        if(message==='AI_ENTITY_FORBIDDEN') throw engine.error('ENTITY_FORBIDDEN',403)
        throw engine.error('QUOTA_NOT_CONFIGURED',503)
      }
    },
    generate:input=>engine.generateAiForm(input,{env}),
    message:code=>Object.hasOwn(engine.ERROR_MESSAGES,code)?engine.ERROR_MESSAGES[code]:engine.ERROR_MESSAGES.AI_UNAVAILABLE,
  }
}
