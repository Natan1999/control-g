import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import test from 'node:test'
import ts from 'typescript'
import Dexie from 'dexie'
import { indexedDB, IDBKeyRange } from 'fake-indexeddb'

async function load(path,replacements=[]) {
  let code=ts.transpileModule(await readFile(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.ES2022,target:ts.ScriptTarget.ES2022}}).outputText
  for(const [pattern,value] of replacements) code=code.replace(pattern,value)
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
}

test('native outbox preserves offline bytes across restart and acknowledges only the matching server receipt',async()=>{
  Dexie.dependencies.indexedDB=indexedDB;Dexie.dependencies.IDBKeyRange=IDBKeyRange
  globalThis.__nativeDexie=Dexie
  const {localDB}=await load('src/lib/dexie-db.ts',[[/import Dexie(?:, \{[^}]+\})? from ['"]dexie['"];?/,'const Dexie=globalThis.__nativeDexie']])
  const {saveCompletedCapture}=await load('src/lib/save-capture.ts')
  let online=false, lost=true, wrongReceipt=true, calls=0
  const records=new Map(), values=new Map()
  const oldStorage=globalThis.localStorage, oldFetch=globalThis.fetch
  globalThis.localStorage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)}
  globalThis.fetch=async(path,options)=>{
    assert.equal(online,true)
    if(path==='/api/v1/auth/session') return Response.json({user:{id:'person',entityId:'tenant',role:'professional'}})
    assert.equal(path,'/api/v1/field/captures');calls++
    const payload=JSON.parse(options.body)
    const previous=records.get(payload.localId)
    if(previous) assert.deepEqual(payload,previous)
    records.set(payload.localId,payload)
    if(lost){lost=false;throw new TypeError('Connection lost after commit')}
    if(wrongReceipt){wrongReceipt=false;return Response.json({id:'server',localId:'wrong',status:'synced'})}
    return Response.json({id:'server',localId:payload.localId,status:'synced',duplicate:Boolean(previous)})
  }
  const native=await load('src/lib/native-client.ts',[[/import \{ Capacitor, CapacitorHttp \} from ['"]@capacitor\/core['"];?/,'const Capacitor={isNativePlatform:()=>false},CapacitorHttp={}']])
  const store={pendingCount:0,setStatus(){},setPendingCount(n){this.pendingCount=n},setSyncComplete(){this.pendingCount=0}}
  globalThis.__nativeHarness={localDB,native,Network:{},useSyncStore:{getState:()=>store},isOnline:async()=>online,databases:{},storage:{},DATABASE_ID:'public',COLLECTION_IDS:{},BUCKET_IDS:{},ID:{},Query:{},BackendError:Error,sha256Blob:async()=>'',organizationCacheValue:()=>({})}
  const sync=await load('src/lib/sync-engine.ts',[
    [/import \{ Network \} from ['"]@capacitor\/network['"];?/,'const {Network}=globalThis.__nativeHarness'],
    [/import \{ useSyncStore \} from ['"]@\/stores\/syncStore['"];?/,'const {useSyncStore}=globalThis.__nativeHarness'],
    [/import \{[^}]+\} from ['"]\.\/backend['"];?/,'const {databases,storage,DATABASE_ID,COLLECTION_IDS,BUCKET_IDS,ID,Query,BackendError}=globalThis.__nativeHarness'],
    [/import \{ localDB \} from ['"]\.\/dexie-db['"];?/,'const {localDB}=globalThis.__nativeHarness'],
    [/import \{ isOnline \} from ['"]\.\/network['"];?/,'const {isOnline}=globalThis.__nativeHarness'],
    [/export \{ isOnline \} from ['"]\.\/network['"];?/,'export {isOnline}'],
    [/import \{ sha256Blob \} from ['"]\.\/capture-integrity['"];?/,'const {sha256Blob}=globalThis.__nativeHarness'],
    [/import \{ organizationCacheValue \} from ['"]\.\/organization-profile['"];?/,'const {organizationCacheValue}=globalThis.__nativeHarness'],
    [/import\(['"]\.\/native-client['"]\)/g,'Promise.resolve(globalThis.__nativeHarness.native)'],
    [/import\.meta\.env\?\.VITE_CONTROL_G_BACKEND/g,"'native'"],
  ])
  try {
    await localDB.delete();await localDB.open()
    const now=Date.now(),bytes=Buffer.from('synthetic-image'),checksum=createHash('sha256').update(bytes).digest('hex')
    const item={localId:'visit',formId:'form',entityId:'tenant',professionalId:'person',familyId:null,answers:{note:'offline',photo:{pendingMediaId:'photo'},_metadata:{capturedAt:now,lat:10.4,lng:-75.5}},status:'completed',formVersion:2,createdAt:now,updatedAt:now}
    await saveCompletedCapture(localDB,item,[{id:'photo',activityLocalId:'visit',answerFieldId:'photo',entityId:'tenant',professionalId:'person',file:new Blob([bytes],{type:'image/png'}),mimeType:'image/png',name:'test.png',bucketId:'field-photos',status:'pending',sha256:checksum}])
    await localDB.formResponses.put({...item,localId:'other-visit',professionalId:'other',answers:{note:'other account'}})
    localDB.close();await localDB.open()
    assert.equal((await sync.processSyncQueue()).pendingCount,3);assert.equal(calls,0)
    online=true
    await sync.processSyncQueue();assert.equal((await localDB.formResponses.get('visit')).status,'completed')
    localDB.close();await localDB.open()
    await sync.processSyncQueue();assert.equal((await localDB.mediaQueue.get('photo')).status,'pending')
    const result=await sync.processSyncQueue()
    assert.equal(result.pendingCount,1);assert.equal(result.synced,false)
    assert.equal((await localDB.formResponses.get('visit')).status,'synced')
    assert.equal((await localDB.mediaQueue.get('photo')).status,'uploaded')
    assert.equal((await localDB.formResponses.get('other-visit')).status,'completed')
    assert.equal(records.size,1);assert.equal(calls,3)
    const received=records.get('visit');assert.deepEqual(Buffer.from(received.media[0].data,'base64'),bytes);assert.equal(received.latitude,10.4);assert.equal(received.formVersion,2)
  } finally {
    await localDB.delete();globalThis.fetch=oldFetch
    if(oldStorage===undefined) delete globalThis.localStorage;else globalThis.localStorage=oldStorage
    delete globalThis.__nativeHarness;delete globalThis.__nativeDexie
  }
})
