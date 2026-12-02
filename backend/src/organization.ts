import { z } from 'zod'

const id=z.string().trim().min(1).max(200)
const text=z.string().trim().max(4000)
const date=z.iso.date()
const role=z.enum(['coordinator','support','professional'])
const account=z.object({email:z.string().trim().email().max(320).transform(s=>s.toLowerCase()),password:z.string().min(12).max(72).refine(s=>Buffer.byteLength(s,'utf8')<=72),full_name:z.string().trim().min(1).max(200),role})
export const teamAccountInput=account.extend({entityId:id}).strict()
const record=z.record(z.string(),z.unknown())
const kind=z.enum(['municipality','public_entity','private_company','ngo','education','operator'])
export const provisionInput=z.object({
  requestId:z.uuid(),
  entity:z.object({
    is_demo:z.boolean(),entity_kind:kind,name:z.string().trim().min(1).max(200),nit:text,contract_number:id,contract_object:text,operator_name:text,department:id,
    country_code:z.string().regex(/^[A-Z]{2}$/),locale:id,timezone:id,currency_code:z.string().regex(/^[A-Z]{3}$/),
    default_map_center:z.object({latitude:z.number().min(-90).max(90),longitude:z.number().min(-180).max(180)}).strict(),
    map_privacy_mode:z.enum(['exact','approximate','aggregate']),map_minimum_group_size:z.number().int().min(1).max(100),map_coverage_target:z.number().int().min(1).max(1000000),
    require_mfa_for_privileged:z.boolean(),period_start:date,period_end:date,families_per_municipality:z.number().int().min(0).max(1000000),
    regional_settings:z.object({entity_kind:kind,organization_sector:id,capture_unit:z.enum(['family','establishment','asset','record']),coverage_mode:z.enum(['administrative','operational_zones']),administrative_division_label:id,administrative_level_1_label:id}).strict(),
    territories:z.array(z.object({id:z.string().max(200),name:id}).strict()).min(1).max(500),
  }).strict(),
  accounts:z.array(account.extend({key:id}).strict()).min(1).max(25),
  demo:z.object({territories:z.array(record).max(500),forms:z.array(record).min(1).max(20),layers:z.array(record).max(20),records:z.array(record).max(1000)}).strict().nullable(),
}).strict().refine(value=>value.entity.period_end>=value.entity.period_start && value.entity.is_demo===Boolean(value.demo) && value.accounts.some(a=>a.role==='coordinator') && new Set(value.accounts.map(a=>a.email)).size===value.accounts.length && new Set(value.accounts.map(a=>a.key)).size===value.accounts.length)

export type ProvisionInput=z.infer<typeof provisionInput>
export type TeamAccountInput=z.infer<typeof teamAccountInput>
