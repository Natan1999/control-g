import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { generate } from 'otplib'
import { encryptFactor,decryptFactor,verifyFactorCode,type EncodedFactor } from '../src/mfa.js'

test('factor is encrypted with authenticated owner context and a verified step cannot be reused',async()=>{
  const key=randomBytes(32),secret='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',factorId='synthetic-factor',accountId='synthetic-account'
  const epoch=1800000000
  const encrypted=encryptFactor(secret,factorId,accountId,key)
  const factor:EncodedFactor={factorId,accountId,...encrypted,lastStep:'-1'}
  assert.equal(decryptFactor(factor,key),secret)
  assert.throws(()=>decryptFactor({...factor,accountId:'other'},key))
  const code=await generate({secret,epoch})
  const step=await verifyFactorCode(factor,code,key,epoch)
  assert.equal(step,Math.floor(epoch/30))
  assert.equal(await verifyFactorCode({...factor,lastStep:String(step)},code,key,epoch),null)
})
