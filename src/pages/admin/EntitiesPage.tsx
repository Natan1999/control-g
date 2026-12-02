import { useState, useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { useNativeBackend,nativeRequest } from '@/lib/native-client'
import { buildMunicipalProvisionBundle, buildReviewProvisionBundle, generateDemoAccounts, generateReviewAccounts, type ProvisionAccount } from '@/lib/entity-provisioning'
import { Plus, Building2, X, Search, MapPin, Calendar, Users, Mail, Hash, Globe2, ShieldCheck } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { TopBar } from '@/components/layout/Sidebar'
import { databases, DATABASE_ID, COLLECTION_IDS } from '@/lib/backend'
import { Query } from '@/lib/backend'
import { getDepartments, getMunicipalities, Department, Municipality } from '@/services/geographyService'
import { ENTITY_KIND_OPTIONS, ORGANIZATION_SECTOR_OPTIONS, CAPTURE_UNIT_OPTIONS, organizationKind, getOrganizationProfile, parseOperationalZones, validateOrganizationSettings, validateOperationTerritories, type EntityKind, type CaptureUnit, type CoverageMode, type OrganizationSector } from '@/lib/organization-profile'
import { countryConfig, countryName, LATAM_COUNTRIES } from '@/config/countries'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'

interface EntityForm {
  entity_kind: EntityKind;
  organization_sector: OrganizationSector;
  capture_unit: CaptureUnit;
  coverage_mode: CoverageMode;
  name: string;
  nit: string;
  contract_number: string;
  contract_object: string;
  operator_name: string;
  country_code: string;
  locale: string;
  timezone: string;
  currency_code: string;
  map_latitude: string;
  map_longitude: string;
  map_privacy_mode: 'exact' | 'approximate' | 'aggregate';
  map_minimum_group_size: number;
  map_coverage_target: number;
  require_mfa_for_privileged: boolean;
  department_id: string;
  department_name: string;
  period_start: string;
  period_end: string;
  families_per_municipality: number;
  coordinator_name: string;
  coordinator_email: string;
  coordinator_password: string;
  municipalities: { id: string; name: string }[];
  manual_municipalities: string;
}

const EMPTY_FORM: EntityForm = {
  entity_kind: 'municipality', organization_sector: 'public_programs', capture_unit: 'family', coverage_mode: 'administrative',
  name: '', nit: '', contract_number: '', contract_object: '', operator_name: '',
  country_code: 'CO', locale: 'es-CO', timezone: 'America/Bogota', currency_code: 'COP', map_privacy_mode: 'exact', map_minimum_group_size: 5, map_coverage_target: 10, require_mfa_for_privileged: true,
  department_id: '', department_name: '', period_start: '', period_end: '',
  families_per_municipality: 35, coordinator_name: '', coordinator_email: '',
  coordinator_password: '', municipalities: [], manual_municipalities: '',
  map_latitude: '', map_longitude: '',
}

const COLORS = {
  primary: '#0038A8',   // Royal Blue
  secondary: '#D4AF37', // Gold
  accent: '#1B3A4B',    // Slate
  surface: '#F8FAFC',
}

export default function AdminEntitiesPage() {
  const [entities, setEntities] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState<EntityForm>(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null)
  
  // Geography data
  const [departments, setDepartments] = useState<Department[]>([])
  const [availableMunicipalities, setAvailableMunicipalities] = useState<Municipality[]>([])
  const [munSearch, setMunSearch] = useState('')
  const [loadingGeography, setLoadingGeography] = useState(false)
  const [countryProfiles, setCountryProfiles] = useState<any[]>([])
  const [savingPolicyId, setSavingPolicyId] = useState('')
  const [demoMode, setDemoMode] = useState(false)
  const [reviewDemoMode, setReviewDemoMode] = useState(false)
  const [demoAccounts, setDemoAccounts] = useState<ProvisionAccount[]>([])
  const [createdAccounts, setCreatedAccounts] = useState<ProvisionAccount[]>([])
  const requestId = useRef(crypto.randomUUID())

  function prepareDemo() {
    setReviewDemoMode(false)
    requestId.current = crypto.randomUUID()
    const accounts = generateDemoAccounts(requestId.current.slice(0,8))
    setDemoAccounts(accounts)
    setDemoMode(true)
    setCreatedAccounts([])
    setForm({ ...EMPTY_FORM, name: 'Alcaldía Villa Esperanza · DEMO', department_name: 'BOLÍVAR', department_id: '13', contract_number: `DEMO-${requestId.current.slice(0,8)}`, contract_object: 'Caracterización ficticia de juventud y servicios públicos', period_start: new Date().toISOString().slice(0,10), period_end: `${new Date().getFullYear()+1}-12-31`, coordinator_name: accounts[0].full_name, coordinator_email: accounts[0].email, coordinator_password: accounts[0].password, map_latitude:'10.36', map_longitude:'-75.42' })
    setShowForm(true)
  }

  function prepareReviewDemo() {
    requestId.current = crypto.randomUUID()
    const accounts = generateReviewAccounts(requestId.current.slice(0,8))
    setDemoAccounts(accounts)
    setDemoMode(true)
    setReviewDemoMode(true)
    setCreatedAccounts([])
    setForm({ ...EMPTY_FORM, entity_kind:'private_company', organization_sector:'other', capture_unit:'record', coverage_mode:'operational_zones',
      name:'Control G · Revisión Play', department_name:'Zona ficticia de revisión', contract_number:`PLAY-${requestId.current.slice(0,8)}`,
      contract_object:'Revisión técnica con cuentas y registros ficticios, sin acceso a clientes reales', operator_name:'DRAN DIGITAL S.A.S.',
      period_start:new Date().toISOString().slice(0,10), period_end:`${new Date().getFullYear()+1}-12-31`,
      coordinator_name:accounts[0].full_name, coordinator_email:accounts[0].email, coordinator_password:accounts[0].password,
      map_latitude:'10.36', map_longitude:'-75.42', families_per_municipality:4, require_mfa_for_privileged:false,
    })
    setShowForm(true)
  }

  const showToast = (msg: string, type: 'success' | 'error' = 'success') => { 
    setToast({ msg, type }); 
    setTimeout(() => setToast(null), 4000) 
  }

  useEffect(() => { 
    loadEntities()
    loadCountryProfiles()
    loadDepartments()
  }, [])

  async function loadCountryProfiles() {
    try {
      const result = await databases.listDocuments(DATABASE_ID, COLLECTION_IDS.COUNTRY_PROFILES, [
        Query.equal('status', 'active'), Query.orderAsc('name'), Query.limit(100),
      ])
      setCountryProfiles(result.documents)
    } catch {
      // The embedded catalog remains an offline/bootstrap fallback only.
      setCountryProfiles([])
    }
  }

  async function loadDepartments() {
    try {
      const depts = await getDepartments()
      setDepartments(depts)
      // Default to Bolívar (13) if available
      const bolivar = depts.find(d => d.id === '13')
      if (bolivar) {
        setForm(f => f.coverage_mode === 'administrative' && f.country_code === 'CO' && !f.department_id ? ({ ...f, department_id: '13', department_name: 'BOLÍVAR' }) : f)
      }
    } catch (err) {
      console.error("Error loading departments", err)
    }
  }

  async function loadMunicipalities(deptId: string) {
    if (!deptId) return
    setLoadingGeography(true)
    try {
      const muns = await getMunicipalities(deptId)
      setAvailableMunicipalities(muns)
    } catch (err) {
      console.error("Error loading municipalities", err)
    } finally {
      setLoadingGeography(false)
    }
  }

  useEffect(() => {
    if (form.coverage_mode === 'administrative' && form.country_code === 'CO' && form.department_id) {
      loadMunicipalities(form.department_id)
      const name = departments.find(d => d.id === form.department_id)?.name || ''
      setForm(f => ({ ...f, department_name: name, municipalities: [] }))
    }
  }, [form.coverage_mode, form.country_code, form.department_id, departments])

  function selectCountry(countryCode: string) {
    const fallback = countryConfig(countryCode)
    const profile = countryProfiles.find(item => item.country_code === countryCode)
    setForm(current => ({
      ...current,
      country_code: profile?.country_code || fallback.code,
      locale: profile?.locale || fallback.locale,
      timezone: profile?.timezone || fallback.timezone,
      currency_code: profile?.currency_code || fallback.currency,
      department_id: '',
      department_name: '',
      municipalities: [],
      manual_municipalities: '',
      map_latitude: '', map_longitude: '',
    }))
    setAvailableMunicipalities([])
  }

  async function loadEntities() {
    try {
      const res = await databases.listDocuments(DATABASE_ID, COLLECTION_IDS.ENTITIES, [
        Query.orderDesc('$createdAt'), 
        Query.limit(50)
      ])
      setEntities(res.documents)
    } catch { 
      setEntities([]) 
    } finally { 
      setLoading(false) 
    }
  }

  const toggleMun = (mId: string, mName: string) =>
    setForm(f => ({
      ...f,
      municipalities: f.municipalities.some(m => m.id === mId)
        ? f.municipalities.filter(x => x.id !== mId)
        : [...f.municipalities, { id: mId, name: mName }],
    }))

  function selectOrganization(kind: EntityKind) {
    const defaults = organizationKind(kind)
    setForm(current => ({ ...current, entity_kind: kind, capture_unit: defaults.defaultUnit,
      coverage_mode: defaults.defaultCoverage, organization_sector: kind === 'municipality' || kind === 'public_entity' ? 'public_programs' : 'other',
      department_id: '', department_name: '', municipalities: [], manual_municipalities: '' }))
  }

  async function handleSave() {
    const settingsError = validateOrganizationSettings(form)
    if (settingsError) { showToast(settingsError, 'error'); return }

    if (!form.name || !form.contract_number || !form.department_name || !form.period_start || !form.period_end ||
        !form.coordinator_email || !form.coordinator_name || !form.coordinator_password) {
      showToast('Completa todos los campos obligatorios (*)', 'error')
      return
    }
    if (form.coordinator_password.length < 12) {
      showToast('La contraseña del coordinador debe tener al menos 12 caracteres', 'error')
      return
    }
    if (form.period_end < form.period_start) {
      showToast('La fecha final no puede ser anterior al inicio del contrato.', 'error')
      return
    }
    if (!Number.isInteger(form.families_per_municipality) || form.families_per_municipality < 0) {
      showToast('La meta territorial debe ser un número entero no negativo.', 'error')
      return
    }
    try { new Intl.DateTimeFormat(form.locale, { timeZone: form.timezone }).format() } catch {
      showToast('Revisa el idioma regional y la zona horaria.', 'error')
      return
    }
    const customCenter = form.map_latitude.trim() !== '' || form.map_longitude.trim() !== ''
    if (!/^[A-Z]{3}$/.test(form.currency_code) || !Number.isInteger(form.map_minimum_group_size) || form.map_minimum_group_size < 1 || form.map_minimum_group_size > 100 || !Number.isInteger(form.map_coverage_target) || form.map_coverage_target < 1 || form.map_coverage_target > 1000000) {
      showToast('Revisa la moneda (tres letras), el mínimo de privacidad (1–100) y la meta de capturas.', 'error')
      return
    }
    if (customCenter && (!form.map_latitude.trim() || !form.map_longitude.trim() || !Number.isFinite(Number(form.map_latitude)) || !Number.isFinite(Number(form.map_longitude)) || Math.abs(Number(form.map_latitude)) > 90 || Math.abs(Number(form.map_longitude)) > 180)) {
      showToast('El centro del mapa necesita latitud (-90 a 90) y longitud (-180 a 180) válidas.', 'error')
      return
    }

    setSaving(true)
    try {
      const center = customCenter ? { latitude: Number(form.map_latitude), longitude: Number(form.map_longitude) } : countryConfig(form.country_code).mapCenter
      const demo = demoMode ? reviewDemoMode ? buildReviewProvisionBundle(demoAccounts.find(account => account.role === 'professional')?.key || '', center) : buildMunicipalProvisionBundle(center) : null
      const territories = demo ? demo.territories : form.coverage_mode === 'administrative' && form.country_code === 'CO' ? form.municipalities : parseOperationalZones(form.manual_municipalities)
      const territoryError = validateOperationTerritories(territories)
      if (territoryError) throw new Error(territoryError)
      const accounts: ProvisionAccount[] = demoMode ? demoAccounts.map((account,index) => index === 0 ? {...account,email:form.coordinator_email,password:form.coordinator_password,full_name:form.coordinator_name} : account) : [{key:'coordinator',email:form.coordinator_email,password:form.coordinator_password,full_name:form.coordinator_name,role:'coordinator'}]
      const entityPayload={
        is_demo: demoMode,
        entity_kind: form.entity_kind,
        territories,
        name: form.name,
        nit: form.nit,
        contract_number: form.contract_number,
        contract_object: form.contract_object,
        operator_name: form.operator_name,
        department: form.department_name,
        country_code: form.country_code,
        country_profile_id: countryProfiles.find(item => item.country_code === form.country_code)?.$id || null,
        locale: form.locale,
        timezone: form.timezone,
        currency_code: form.currency_code,
        default_map_center: center,
        map_privacy_mode: form.map_privacy_mode,
        map_minimum_group_size: form.map_minimum_group_size,
        map_coverage_target: form.map_coverage_target,
        require_mfa_for_privileged: form.require_mfa_for_privileged,
        regional_settings: {
          entity_kind: form.entity_kind, organization_sector: form.organization_sector,
          capture_unit: form.capture_unit, coverage_mode: form.coverage_mode,
          administrative_division_label: form.coverage_mode === 'operational_zones' ? 'Zona de operación' : countryProfiles.find(item => item.country_code === form.country_code)?.administrative_levels?.[1] || countryConfig(form.country_code).adminLevel2Label,
          administrative_level_1_label: form.coverage_mode === 'operational_zones' ? 'Región operativa' : countryProfiles.find(item => item.country_code === form.country_code)?.administrative_levels?.[0] || countryConfig(form.country_code).adminLevel1Label,
        },
        period_start: form.period_start,
        period_end: form.period_end,
        families_per_municipality: form.families_per_municipality,
        status: 'active',
        created_by: form.coordinator_email,
      }
      if(useNativeBackend) {
        const {country_profile_id:_country,status:_status,created_by:_createdBy,...entity}=entityPayload
        await nativeRequest('/api/v1/management/entities','POST',{requestId:requestId.current,entity,accounts,demo})
      } else {
        const {error}=await supabase.rpc('provision_entity',{p_request_id:requestId.current,p_accounts:accounts,p_demo:demo,p_entity:entityPayload})
        if(error) throw new Error(error.code === 'PGRST202' ? 'Falta aplicar la migración de creación de entidades en Supabase. No se creó ningún usuario ni entidad.' : error.message)
      }
      setCreatedAccounts(accounts)
      requestId.current = crypto.randomUUID()

      showToast(`Organización "${form.name}" y coordinador creados exitosamente`)
      setShowForm(false)
      setForm(EMPTY_FORM)
      setDemoAccounts([])
      setDemoMode(false)
      setReviewDemoMode(false)
      loadEntities()
    } catch (err: any) {
      showToast('Error al guardar: ' + (err?.message ?? 'intenta de nuevo'), 'error')
    } finally {
      setSaving(false)
    }
  }

  async function toggleStatus(entity: any) {
    const newStatus = entity.status === 'active' ? 'suspended' : 'active'
    try {
      await databases.updateDocument(DATABASE_ID, COLLECTION_IDS.ENTITIES, entity.$id, { status: newStatus })
      setEntities(prev => prev.map(e => e.$id === entity.$id ? { ...e, status: newStatus } : e))
      showToast(`Entidad ${newStatus === 'active' ? 'activada' : 'suspendida'}`)
    } catch { 
      showToast('Error al actualizar estado', 'error') 
    }
  }

  async function toggleMfa(entity: any) {
    const enabled = !entity.require_mfa_for_privileged
    try {
      await databases.updateDocument(DATABASE_ID, COLLECTION_IDS.ENTITIES, entity.$id, { require_mfa_for_privileged: enabled })
      setEntities(previous => previous.map(item => item.$id === entity.$id ? { ...item, require_mfa_for_privileged: enabled } : item))
      showToast(enabled ? 'MFA obligatorio activado para perfiles privilegiados' : 'MFA obligatorio desactivado')
    } catch {
      showToast('No fue posible actualizar la política MFA', 'error')
    }
  }

  async function saveSpatialPolicy(entity: any) {
    const minimumGroupSize = Math.min(100, Math.max(1, Number(entity.map_minimum_group_size || 5)))
    const coverageTarget = Math.min(1_000_000, Math.max(1, Number(entity.map_coverage_target || 10)))
    setSavingPolicyId(entity.$id)
    try {
      await databases.updateDocument(DATABASE_ID, COLLECTION_IDS.ENTITIES, entity.$id, {
        map_privacy_mode: entity.map_privacy_mode || 'exact',
        map_minimum_group_size: minimumGroupSize,
        map_coverage_target: coverageTarget,
      })
      setEntities(previous => previous.map(item => item.$id === entity.$id ? {
        ...item,
        map_minimum_group_size: minimumGroupSize,
        map_coverage_target: coverageTarget,
      } : item))
      showToast('Política cartográfica guardada')
    } catch {
      showToast('No fue posible guardar la política cartográfica', 'error')
    } finally { setSavingPolicyId('') }
  }

  function updateEntityPolicyDraft(entityId: string, field: string, value: string | number) {
    setEntities(previous => previous.map(item => item.$id === entityId ? { ...item, [field]: value } : item))
  }

  const filteredMuns = availableMunicipalities.filter(m => 
    m.name.toLowerCase().includes(munSearch.toLowerCase())
  )

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto min-h-screen">
      <TopBar
        title="Organizaciones y operaciones"
        subtitle="Empresas privadas, entidades públicas y organizaciones de Latinoamérica"
        actions={
          <div className="flex flex-wrap gap-3"><button type="button" onClick={prepareReviewDemo} className="flex min-h-12 items-center rounded-2xl border border-slate-200 px-4 text-sm font-bold">Crear demo de revisión (2 cuentas)</button><button type="button" onClick={prepareDemo} className="flex min-h-12 items-center rounded-2xl border border-slate-200 px-4 text-sm font-bold">Crear alcaldía demo privada</button><button
            onClick={() => { setDemoMode(false); setReviewDemoMode(false); setDemoAccounts([]); setForm(EMPTY_FORM); requestId.current=crypto.randomUUID(); setShowForm(true) }}
            className="flex items-center gap-2 px-6 py-3 text-white rounded-2xl text-sm font-bold shadow-lg shadow-blue-500/20 active:scale-95 transition-all"
            style={{ background: COLORS.primary }}
          >
            <Plus size={18} /> Nueva organización
          </button></div>
        }
      />

      {createdAccounts.length > 0 && <section className="my-6 rounded-2xl border border-emerald-200 bg-emerald-50 p-5"><h2 className="font-bold">Entidad creada · accesos institucionales</h2><p className="mt-2 text-sm">Estos usuarios ingresan por /login en web y APK. Conserva las claves temporales antes de cerrar: no se volverán a mostrar. Cada usuario deberá cambiarlas; los perfiles privilegiados siguen la política MFA de la entidad.</p><div className="mt-4 space-y-3">{createdAccounts.map(account => <div key={account.key} className="rounded-xl bg-white p-3 text-sm"><strong>{account.full_name} · {account.role}</strong><p className="break-all">{account.email}</p><code className="block break-all select-all">{account.password}</code></div>)}</div><button type="button" onClick={() => setCreatedAccounts([])} className="mt-4 min-h-11 font-bold">Ya guardé los accesos · ocultar claves</button></section>}

      {loading ? (
        <div className="mt-20 flex flex-col items-center gap-4">
          <div className="w-10 h-10 border-4 border-blue-100 border-t-blue-600 rounded-full animate-spin" />
          <p className="text-muted-foreground animate-pulse">Sincronizando con la nube...</p>
        </div>
      ) : entities.length === 0 ? (
        <div className="mt-24 text-center max-w-sm mx-auto">
          <div className="w-24 h-24 bg-blue-50 rounded-full flex items-center justify-center mx-auto mb-6">
            <Building2 size={40} className="text-blue-600" />
          </div>
          <h3 className="text-xl font-bold text-slate-900 mb-2">Sin Entidades Activas</h3>
          <p className="text-muted-foreground mb-8">Registra una empresa, entidad pública u organización y define su operación de campo.</p>
          <button 
            onClick={() => setShowForm(true)} 
            className="w-full px-5 py-3 text-white rounded-2xl font-bold shadow-xl shadow-blue-500/20" 
            style={{ background: COLORS.primary }}
          >
            Registrar Primera Entidad
          </button>
        </div>
      ) : (
        <div className="mt-8 grid gap-5 sm:grid-cols-1 lg:grid-cols-2">
          {entities.map((e: any) => (
            <motion.div 
              layout
              key={e.$id} 
              className="group bg-white rounded-3xl border border-slate-100 p-6 shadow-sm hover:shadow-xl hover:shadow-blue-500/5 transition-all"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-3 mb-3">
                    <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center text-blue-600 group-hover:scale-110 transition-transform">
                      <Building2 size={20} />
                    </div>
                    <div>
                      <h3 className="font-bold text-slate-900 leading-tight truncate">{e.name}</h3>
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                          e.status === 'active' ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'
                        }`}>
                          {e.status === 'active' ? 'Activo' : 'Suspendido'}
                        </span>
                        <span className="text-xs text-slate-400">{getOrganizationProfile(e.regional_settings).kindLabel} · {countryName(e.country_code)} · {e.department}</span>
                        {e.require_mfa_for_privileged && <span className="text-[10px] font-bold text-emerald-700">· MFA</span>}
                      </div>
                    </div>
                  </div>
                  
                  <div className="grid grid-cols-2 gap-y-3 gap-x-4 mt-4">
                    <div className="flex items-center gap-2">
                      <Hash size={14} className="text-slate-400" />
                      <span className="text-sm font-medium text-slate-600 truncate">{e.contract_number}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Users size={14} className="text-slate-400" />
                      <span className="text-sm font-medium text-slate-600">{e.families_per_municipality} {getOrganizationProfile(e.regional_settings).unitPlural}/zona</span>
                    </div>
                    <div className="flex items-center gap-2 col-span-2">
                      <Calendar size={14} className="text-slate-400" />
                      <span className="text-sm text-slate-500">{e.period_start} — {e.period_end}</span>
                    </div>
                  </div>
                  <Link to={`/admin/entities/${encodeURIComponent(e.$id)}/team`} className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-3 text-sm font-bold text-[#1B3A4B] hover:bg-slate-50"><Users size={16} /> Administrar equipo</Link>
                  <details className="mt-5 rounded-2xl border border-slate-100 bg-slate-50/70 p-3">
                    <summary className="cursor-pointer text-xs font-black uppercase tracking-wide text-[#1B3A4B]">Política del mapa</summary>
                    <div className="mt-4 grid gap-3 sm:grid-cols-3">
                      <label className="text-[10px] font-bold uppercase text-slate-500">Precisión<select value={e.map_privacy_mode || 'exact'} onChange={event => updateEntityPolicyDraft(e.$id, 'map_privacy_mode', event.target.value)} className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-white px-2 text-xs normal-case text-slate-800"><option value="exact">Exacta</option><option value="approximate">~100 m</option><option value="aggregate">~1 km</option></select></label>
                      <label className="text-[10px] font-bold uppercase text-slate-500">Supresión mínima<input type="number" min={1} max={100} value={e.map_minimum_group_size || 5} onChange={event => updateEntityPolicyDraft(e.$id, 'map_minimum_group_size', Number(event.target.value))} className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs normal-case text-slate-800" /></label>
                      <label className="text-[10px] font-bold uppercase text-slate-500">Meta por zona<input type="number" min={1} max={1000000} value={e.map_coverage_target || 10} onChange={event => updateEntityPolicyDraft(e.$id, 'map_coverage_target', Number(event.target.value))} className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs normal-case text-slate-800" /></label>
                    </div>
                    <button type="button" disabled={savingPolicyId === e.$id} onClick={() => void saveSpatialPolicy(e)} className="mt-3 min-h-10 w-full rounded-xl bg-[#1B3A4B] px-3 text-xs font-black text-white disabled:opacity-50">{savingPolicyId === e.$id ? 'Guardando…' : 'Guardar política cartográfica'}</button>
                  </details>
                </div>
                
                <div className="flex flex-col gap-2">
                  <button onClick={() => void toggleMfa(e)} className={`p-2.5 rounded-2xl border transition-all ${e.require_mfa_for_privileged ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-slate-200 text-slate-400 hover:bg-slate-50'}`} title={e.require_mfa_for_privileged ? 'Desactivar MFA obligatorio' : 'Activar MFA obligatorio'}><ShieldCheck size={18} /></button>
                  <button
                    onClick={() => toggleStatus(e)}
                    className={`p-2.5 rounded-2xl border transition-all ${
                      e.status === 'active' 
                        ? 'border-rose-100 text-rose-500 hover:bg-rose-50' 
                        : 'border-emerald-100 text-emerald-500 hover:bg-emerald-50'
                    }`}
                    title={e.status === 'active' ? 'Suspender Entidad' : 'Activar Entidad'}
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>
            </motion.div>
          ))}
        </div>
      )}

      {/* Create Entity Modal */}
      <Dialog open={showForm} onOpenChange={open => { if (!saving) setShowForm(open) }}>
            <DialogContent
              onEscapeKeyDown={event => { if (saving) event.preventDefault() }}
              onPointerDownOutside={event => { if (saving) event.preventDefault() }}
              className="bg-white rounded-2xl sm:rounded-[32px] w-[calc(100%-1rem)] max-w-3xl max-h-[92dvh] overflow-y-auto shadow-2xl p-0 gap-0 [&>button]:hidden"
            >
              <div className="absolute top-0 left-0 right-0 h-1.5" style={{ background: `linear-gradient(90deg, ${COLORS.primary}, ${COLORS.secondary})` }} />

              <div className="sticky top-0 z-10 bg-white px-5 sm:px-8 py-6 flex items-center justify-between gap-3 border-b border-slate-100">
                <div>
                  <DialogTitle className="font-bold text-2xl text-slate-900">Nueva operación</DialogTitle>
                  <DialogDescription className="text-sm text-slate-500">Configura el tipo de organización, su cobertura y su equipo responsable</DialogDescription>
                </div>
                <button aria-label="Cerrar nueva operación" disabled={saving} onClick={() => setShowForm(false)} className="p-3 hover:bg-slate-100 rounded-2xl transition-colors">
                  <X size={20} className="text-slate-400" />
                </button>
              </div>

              <div className="p-5 sm:p-8">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="md:col-span-2 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                    <h3 className="font-bold text-slate-900">Perfil de la operación</h3>
                    <p className="mt-1 text-sm leading-6 text-slate-600">Una empresa puede organizar clientes, establecimientos y visitas por zonas comerciales; no necesita depender de un solo municipio.</p>
                    <div className="mt-4 grid gap-4 sm:grid-cols-2">
                      <label className="text-sm font-semibold">Tipo de organización<select disabled={demoMode} value={form.entity_kind} onChange={event => selectOrganization(event.target.value as EntityKind)} className="mt-2 min-h-12 w-full rounded-xl border border-slate-300 bg-white p-3 text-sm">{ENTITY_KIND_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
                      <label className="text-sm font-semibold">Sector de actividad<select disabled={demoMode} value={form.organization_sector} onChange={event => setForm(current => ({...current, organization_sector:event.target.value as OrganizationSector}))} className="mt-2 min-h-12 w-full rounded-xl border border-slate-300 bg-white p-3 text-sm">{ORGANIZATION_SECTOR_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
                      <label className="text-sm font-semibold">Unidad de registro<select disabled={demoMode} value={form.capture_unit} onChange={event => setForm(current => ({...current, capture_unit:event.target.value as CaptureUnit}))} className="mt-2 min-h-12 w-full rounded-xl border border-slate-300 bg-white p-3 text-sm">{CAPTURE_UNIT_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
                      <label className="text-sm font-semibold">Organización de la cobertura<select disabled={demoMode} value={form.coverage_mode} onChange={event => setForm(current => ({...current, coverage_mode:event.target.value as CoverageMode,department_id:'',department_name:'',municipalities:[],manual_municipalities:''}))} className="mt-2 min-h-12 w-full rounded-xl border border-slate-300 bg-white p-3 text-sm"><option value="administrative">Divisiones administrativas del país</option><option value="operational_zones">Zonas de operación o cobertura nacional</option></select></label>
                    </div>
                  </div>
                  {/* Basic Info Section */}
                  <div className="md:col-span-2 flex items-center gap-2 mb-2">
                    <span className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center font-bold text-xs">1</span>
                    <h4 className="font-bold text-slate-800">{reviewDemoMode ? 'Revisión Play · 2 cuentas, 2 formularios y 24 registros ficticios' : demoMode ? 'Alcaldía demo privada · 5 cuentas, 2 formularios y 240 respuestas' : 'Información de la organización'}</h4>
                  </div>
                  
                  <div className="md:col-span-2">
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">Nombre de la organización *</label>
                    <div className="relative">
                      <Building2 className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                      <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                        placeholder="Ej: Empresa de distribución o Alcaldía de Cartagena"
                        className="w-full pl-12 pr-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner" />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">NIT, RUC o identificación fiscal</label>
                    <input value={form.nit} onChange={e => setForm(f => ({ ...f, nit: e.target.value }))}
                      placeholder="890000XXX-1"
                      className="w-full px-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner" />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">Código de contrato o proyecto *</label>
                    <input value={form.contract_number} onChange={e => setForm(f => ({ ...f, contract_number: e.target.value }))}
                      placeholder="CONTR-2025-001"
                      className="w-full px-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner" />
                  </div>

                  <div className="md:col-span-2 mb-2 mt-4 flex items-center gap-2">
                    <span className="w-8 h-8 rounded-lg bg-orange-50 text-orange-600 flex items-center justify-center font-bold text-xs">2</span>
                    <h4 className="font-bold text-slate-800">Ubicación y Cobertura</h4>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">País *</label>
                    <div className="relative">
                      <Globe2 className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                      <select
                        value={form.country_code}
                        onChange={event => selectCountry(event.target.value)}
                        className="w-full pl-12 pr-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner appearance-none cursor-pointer"
                      >
                        {(countryProfiles.length
                          ? countryProfiles.map(profile => ({ code: profile.country_code, name: profile.name }))
                          : LATAM_COUNTRIES
                        ).map(country => <option key={country.code} value={country.code}>{country.name}</option>)}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">
                      {form.coverage_mode === 'operational_zones' ? 'Región o cobertura comercial' : countryConfig(form.country_code).adminLevel1Label} *
                    </label>
                    {form.coverage_mode === 'administrative' && form.country_code === 'CO' ? (
                      <div className="relative">
                        <MapPin className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                        <select
                          value={form.department_id}
                          onChange={event => setForm(current => ({ ...current, department_id: event.target.value }))}
                          className="w-full pl-12 pr-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner appearance-none cursor-pointer"
                        >
                          <option value="">Seleccionar departamento...</option>
                          {departments.map(department => <option key={department.id} value={department.id}>{department.name}</option>)}
                        </select>
                      </div>
                    ) : (
                      <input
                        value={form.department_name}
                        onChange={event => setForm(current => ({ ...current, department_name: event.target.value }))}
                        placeholder={form.coverage_mode === 'operational_zones' ? 'Ej: Nacional, Caribe o Región centro' : `Nombre de ${countryConfig(form.country_code).adminLevel1Label.toLowerCase()}`}
                        className="w-full px-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner"
                      />
                    )}
                  </div>

                  <div className="col-span-full grid gap-4 sm:grid-cols-3">
                    <label className="text-xs font-bold text-slate-500">Idioma regional<input value={form.locale} onChange={event => setForm(current => ({ ...current, locale: event.target.value }))} placeholder="es-CO" className="mt-2 w-full rounded-xl border p-3 text-sm" /></label>
                    <label className="text-xs font-bold text-slate-500">Zona horaria<input value={form.timezone} onChange={event => setForm(current => ({ ...current, timezone: event.target.value }))} placeholder="America/Bogota" className="mt-2 w-full rounded-xl border p-3 text-sm" /></label>
                    <label className="text-xs font-bold text-slate-500">Moneda<input value={form.currency_code} maxLength={3} onChange={event => setForm(current => ({ ...current, currency_code: event.target.value.toUpperCase() }))} placeholder="COP" className="mt-2 w-full rounded-xl border p-3 text-sm" /></label>
                    <label className="text-xs font-bold text-slate-500">Centro del mapa: latitud<input type="number" step="any" min={-90} max={90} value={form.map_latitude} onChange={event => setForm(current => ({ ...current, map_latitude: event.target.value }))} placeholder="Opcional" className="mt-2 w-full rounded-xl border p-3 text-sm" /></label>
                    <label className="text-xs font-bold text-slate-500">Centro del mapa: longitud<input type="number" step="any" min={-180} max={180} value={form.map_longitude} onChange={event => setForm(current => ({ ...current, map_longitude: event.target.value }))} placeholder="Opcional" className="mt-2 w-full rounded-xl border p-3 text-sm" /></label>
                    <p className="self-center text-xs leading-5 text-slate-500">Personaliza la operación territorial. Los límites oficiales se cargan como capas GeoJSON desde el mapa; el centro no reemplaza la cartografía local.</p>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">Meta por territorio ({getOrganizationProfile(form).unitPlural})</label>
                    <input type="number" value={form.families_per_municipality} onChange={e => setForm(f => ({ ...f, families_per_municipality: +e.target.value }))}
                      className="w-full px-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner" />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">Privacidad del mapa</label>
                    <select
                      value={form.map_privacy_mode}
                      onChange={event => setForm(current => ({ ...current, map_privacy_mode: event.target.value as EntityForm['map_privacy_mode'] }))}
                      className="w-full px-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner"
                    >
                      <option value="exact">Exacta — operación predio a predio</option>
                      <option value="approximate">Aproximada — cuadrícula de ~100 m</option>
                      <option value="aggregate">Agregada — cuadrícula de ~1 km</option>
                    </select>
                    <p className="mt-2 text-xs leading-5 text-slate-500">Controla la precisión mostrada y exportada; la captura GPS original permanece protegida en Supabase.</p>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">Supresión mínima por zona</label>
                    <input type="number" min={1} max={100} value={form.map_minimum_group_size} onChange={event => setForm(current => ({ ...current, map_minimum_group_size: Number(event.target.value) }))} className="w-full px-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner" />
                    <p className="mt-2 text-xs leading-5 text-slate-500">Los conteos menores a este valor se muestran como grupo protegido.</p>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">Meta de capturas por zona</label>
                    <input type="number" min={1} max={1000000} value={form.map_coverage_target} onChange={event => setForm(current => ({ ...current, map_coverage_target: Number(event.target.value) }))} className="w-full px-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner" />
                    <p className="mt-2 text-xs leading-5 text-slate-500">La coropleta usa esta meta fija para comparar zonas sin distorsionar por el máximo del corte.</p>
                  </div>

                  <label className="flex items-start gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
                    <input type="checkbox" checked={form.require_mfa_for_privileged} onChange={event => setForm(current => ({ ...current, require_mfa_for_privileged: event.target.checked }))} className="mt-1 h-5 w-5 accent-emerald-700" />
                    <span><span className="block text-sm font-black text-emerald-950">Exigir MFA a perfiles privilegiados</span><span className="mt-1 block text-xs leading-5 text-emerald-800">Coordinación y apoyo deberán verificar un código TOTP antes de consultar información institucional sensible.</span></span>
                  </label>

                  <div className="md:col-span-2">
                    <div className="flex items-center justify-between mb-2">
                      <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider ml-1">
                        {form.coverage_mode === 'operational_zones' ? 'Zonas comerciales o de operación' : countryConfig(form.country_code).adminLevel2Label + ' de operación'}
                      </label>
                      {!demoMode && form.coverage_mode === 'administrative' && form.country_code === 'CO' && <span className="text-[10px] font-bold text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full">{form.municipalities.length} Seleccionados</span>}
                    </div>
                    {demoMode ? <p className="rounded-xl bg-blue-50 p-4 text-sm text-blue-950">La demo crea seis sectores ficticios: Centro, La Esperanza, Los Cedros, El Progreso, Ribera y Zona rural. Sus capas y capturas se ubican alrededor del centro del mapa configurado. No representan límites oficiales.</p> : form.coverage_mode === 'administrative' && form.country_code === 'CO' ? <>
                      <div className="relative mb-3">
                        <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
                        <input value={munSearch} onChange={event => setMunSearch(event.target.value)} placeholder="Filtrar municipios..." className="w-full pl-11 pr-4 py-3 bg-slate-50 border-none rounded-2xl text-xs font-medium focus:ring-2 focus:ring-blue-500/10 focus:bg-white transition-all" />
                      </div>
                      <div className="bg-slate-50/50 rounded-2xl p-4 max-h-48 overflow-y-auto">
                        {loadingGeography ? <p className="text-center text-xs text-slate-400 py-4 italic animate-pulse">Consultando DIVIPOLA...</p> : availableMunicipalities.length === 0 ? <p className="text-center text-xs text-slate-400 py-4">Selecciona un departamento primero</p> : (
                          <div className="flex flex-wrap gap-2">{filteredMuns.map(municipality => <button key={municipality.id} type="button" onClick={() => toggleMun(municipality.id, municipality.name)} className={`text-[11px] px-3 py-1.5 rounded-xl font-bold transition-all ${form.municipalities.some(item => item.id === municipality.id) ? 'bg-blue-600 text-white shadow-md' : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-100 shadow-sm'}`}>{municipality.name}</button>)}</div>
                        )}
                      </div>
                    </> : (
                      <textarea
                        value={form.manual_municipalities}
                        onChange={event => setForm(current => ({ ...current, manual_municipalities: event.target.value }))}
                        placeholder={form.coverage_mode === 'operational_zones' ? 'Ej: Región Caribe; Región Andina; Clientes industriales' : `Escribe ${countryConfig(form.country_code).adminLevel2Label.toLowerCase()} separados por punto y coma o una línea por cada uno`}
                        className="min-h-32 w-full bg-slate-50 px-4 py-3 text-sm font-medium shadow-inner outline-none focus:ring-2 focus:ring-blue-500/20"
                      />
                    )}
                  </div>

                  <div className="md:col-span-2 mb-2 mt-4 flex items-center gap-2">
                    <span className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center font-bold text-xs">3</span>
                    <h4 className="font-bold text-slate-800">Coordinador General &amp; Vigencia</h4>
                  </div>

                  <div className="md:col-span-2">
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">Nombre Completo del Coordinador *</label>
                    <div className="relative">
                      <Users className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                      <input value={form.coordinator_name} onChange={e => setForm(f => ({ ...f, coordinator_name: e.target.value }))}
                        placeholder="Ej: María Fernanda González"
                        className="w-full pl-12 pr-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner" />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">Email Coordinador *</label>
                    <div className="relative">
                      <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                      <input type="email" value={form.coordinator_email} onChange={e => setForm(f => ({ ...f, coordinator_email: e.target.value }))}
                        placeholder="coordinador@proyecto.com"
                        className="w-full pl-12 pr-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner" />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">Contraseña Temporal * (mín. 12 caracteres)</label>
                    <input type="password" value={form.coordinator_password} onChange={e => setForm(f => ({ ...f, coordinator_password: e.target.value }))}
                      placeholder="Contraseña temporal segura"
                      className="w-full px-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner" />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">Contratista / Operador Logístico</label>
                    <input value={form.operator_name} onChange={e => setForm(f => ({ ...f, operator_name: e.target.value }))}
                      placeholder="Ej: Consorcio Bolívar 2025"
                      className="w-full px-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner" />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">Fecha de Inicio *</label>
                    <input type="date" value={form.period_start} onChange={e => setForm(f => ({ ...f, period_start: e.target.value }))}
                      className="w-full px-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner" />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">Fecha de Finalización *</label>
                    <input type="date" value={form.period_end} onChange={e => setForm(f => ({ ...f, period_end: e.target.value }))}
                      className="w-full px-4 py-3.5 bg-slate-50 border-none rounded-2xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all shadow-inner" />
                  </div>

                </div>

                <div className="flex gap-4 mt-10">
                  <button disabled={saving} onClick={() => setShowForm(false)} className="flex-1 py-4 text-slate-500 font-bold hover:bg-slate-50 rounded-[20px] transition-all">
                    Cancelar
                  </button>
                  <button onClick={handleSave} disabled={saving}
                    className="flex-[2] py-4 text-white rounded-[20px] text-sm font-bold disabled:opacity-60 shadow-xl shadow-blue-600/20 active:scale-[0.98] transition-all"
                    style={{ background: COLORS.primary }}>
                    {saving ? 'Configurando Entidad...' : 'Confirmar y Crear Operación'}
                  </button>
                </div>
              </div>
            </DialogContent>
      </Dialog>

      {/* Premium Toast */}
      <AnimatePresence>
        {toast && (
          <motion.div 
            initial={{ opacity: 0, y: 100 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95 }}
            className={`fixed bottom-8 left-1/2 -translate-x-1/2 px-6 py-4 rounded-3xl shadow-2xl flex items-center gap-3 z-50 border ${
              toast.type === 'error' ? 'bg-rose-50 border-rose-100 text-rose-600' : 'bg-slate-900 border-slate-700 text-white'
            }`}
          >
            {toast.type === 'success' ? (
              <div className="w-6 h-6 rounded-full bg-emerald-500 flex items-center justify-center text-white">
                <Plus size={14} className="rotate-45" />
              </div>
            ) : (
              <X size={20} />
            )}
            <span className="font-bold text-sm">{toast.msg}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
