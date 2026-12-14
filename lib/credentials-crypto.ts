import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// App-level encryption of the project credentials' secrets (revenueos_project_credentials.secret):
// AES-256-GCM, written as v1.<iv>.<tag>.<ciphertext> (base64url, no padding). The key is CREDENTIALS_KEY:
// 32 bytes, base64. brain/credentials_crypto.py is the same; a shared test vector keeps them in step.

/** The key from CREDENTIALS_KEY, or null when it is missing or not 32 bytes ("Credentials not configured"). */
export function credentialsKey(value = process.env.CREDENTIALS_KEY): Buffer | null {
  const key = Buffer.from((value ?? "").trim(), "base64");
  return key.length === 32 ? key : null;
}

export function encryptSecret(text: string, key: Buffer, iv: Buffer = randomBytes(12)): string {
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), ct].map((part) => (typeof part === "string" ? part : part.toString("base64url"))).join(".");
}

/** The text, or throws when the value is not ours, was changed, or the key is wrong. */
export function decryptSecret(token: string, key: Buffer): string {
  const [version, iv, tag, ct, ...rest] = token.split(".");
  if (version !== "v1" || rest.length || !iv || !tag || ct === undefined) throw new Error("Not an encrypted credential.");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}
