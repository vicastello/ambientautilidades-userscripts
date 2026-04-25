import crypto from 'node:crypto';

const ALGO = 'aes-256-gcm';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

function getKey(): Buffer {
  const keyHex = process.env.BYOK_ENCRYPTION_KEY;
  if (!keyHex) {
    throw new Error('BYOK_ENCRYPTION_KEY not set');
  }
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (keyBuf.length !== 32) {
    throw new Error(
      `BYOK_ENCRYPTION_KEY must be 64 hex chars (32 bytes); got ${keyBuf.length} bytes`,
    );
  }
  return keyBuf;
}

export interface EncryptedPayload {
  iv: string; // hex-encoded IV
  ciphertext: string; // hex-encoded ciphertext + auth tag concatenated
}

export function encrypt(plaintext: string): EncryptedPayload {
  const key = getKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  // Store ciphertext || authTag together to keep the DB row compact.
  const combined = Buffer.concat([encrypted, authTag]);
  return {
    iv: iv.toString('hex'),
    ciphertext: combined.toString('hex'),
  };
}

export function decrypt(payload: EncryptedPayload): string {
  const key = getKey();
  const iv = Buffer.from(payload.iv, 'hex');
  const combined = Buffer.from(payload.ciphertext, 'hex');
  if (combined.length <= AUTH_TAG_BYTES) {
    throw new Error('ciphertext too short');
  }
  const encrypted = combined.subarray(0, combined.length - AUTH_TAG_BYTES);
  const authTag = combined.subarray(combined.length - AUTH_TAG_BYTES);
  const decipher = crypto.createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export function keyPreview(plaintextKey: string): string {
  const tail = plaintextKey.slice(-4);
  return `sk-...${tail}`;
}
