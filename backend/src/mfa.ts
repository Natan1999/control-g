import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { verify } from 'otplib'

export type EncodedFactor = { factorId: string; accountId: string; ciphertext: Buffer; nonce: Buffer; tag: Buffer; lastStep: string }

export function readMfaKey(path: string): Buffer {
  const raw = readFileSync(path, 'utf8').trim()
  if (!/^[a-fA-F0-9]{64}$/.test(raw)) throw new Error('Invalid MFA encryption key')
  return Buffer.from(raw, 'hex')
}

function aad(factorId: string, accountId: string) { return Buffer.from(`control-g/mfa/v1/${factorId}/${accountId}`, 'utf8') }

export function encryptFactor(secret: string, factorId: string, accountId: string, key: Buffer) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm',key,nonce)
  cipher.setAAD(aad(factorId,accountId))
  const ciphertext = Buffer.concat([cipher.update(secret,'utf8'),cipher.final()])
  return { ciphertext,nonce,tag:cipher.getAuthTag() }
}

export function decryptFactor(factor: EncodedFactor, key: Buffer) {
  const decipher = createDecipheriv('aes-256-gcm',key,factor.nonce)
  decipher.setAAD(aad(factor.factorId,factor.accountId))
  decipher.setAuthTag(factor.tag)
  return Buffer.concat([decipher.update(factor.ciphertext),decipher.final()]).toString('utf8')
}

export async function verifyFactorCode(factor: EncodedFactor, token: string, key: Buffer, epoch?: number) {
  if (!/^\d{6}$/.test(token)) return null
  const lastStep = Number(factor.lastStep)
  if (!Number.isSafeInteger(lastStep) || lastStep < -1) return null
  try {
    const result = await verify({ secret: decryptFactor(factor,key), token, epochTolerance: 30,
      ...(epoch === undefined ? {} : {epoch}), ...(lastStep < 0 ? {} : {afterTimeStep: lastStep}) })
    return result.valid && 'timeStep' in result && Number.isSafeInteger(result.timeStep) ? result.timeStep : null
  } catch { return null }
}
