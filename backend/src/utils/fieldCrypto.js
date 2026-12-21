// AES-256-GCM encryption for government ID numbers.
// Key: DATA_ENCRYPTION_KEY = 32 random bytes, base64. Keep a safe copy:
// if it is lost, the stored numbers cannot be recovered.
const crypto = require("crypto");

const PREFIX = "enc:v1:";
const ENCRYPTED_COLUMNS = [
  "pan_no",
  "aadhaar_no",
  "uan_no",
  "pf_no",
  "esi_no",
  "voter_id",
  "passport_no",
  "driving_licence_no",
  "physically_handicapped", // health information, stored encrypted
];

function getKey() {
  const key = Buffer.from(process.env.DATA_ENCRYPTION_KEY || "", "base64");
  if (key.length !== 32) {
    throw new Error("DATA_ENCRYPTION_KEY is missing or not 32 bytes (base64)");
  }
  return key;
}

const isEncrypted = (v) => typeof v === "string" && v.startsWith(PREFIX);

// `context` ties a value to one org + user + column, so a ciphertext copied
// into another person's row will not decrypt.
function encrypt(plain, context) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getKey(), iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([
    cipher.update(String(plain), "utf8"),
    cipher.final(),
  ]);
  return (
    PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")
  );
}

function decrypt(value, context) {
  if (!isEncrypted(value)) return value;
  const raw = Buffer.from(value.slice(PREFIX.length), "base64");
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getKey(),
    raw.subarray(0, 12),
    {
      authTagLength: 16,
    },
  );
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([
    decipher.update(raw.subarray(28)),
    decipher.final(),
  ]).toString("utf8");
}

// Files: output is iv(12) + tag(16) + ciphertext, as one Buffer.
function encryptBuffer(buf, context) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getKey(), iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(buf), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function decryptBuffer(raw, context) {
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getKey(),
    raw.subarray(0, 12),
    {
      authTagLength: 16,
    },
  );
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
}

const contextFor = (orgId, userId, column) => `${orgId}:${userId}:${column}`;

function encryptIds(row, orgId, userId) {
  const out = { ...row };
  for (const column of ENCRYPTED_COLUMNS) {
    if (out[column] && !isEncrypted(out[column])) {
      out[column] = encrypt(out[column], contextFor(orgId, userId, column));
    }
  }
  return out;
}

module.exports = {
  ENCRYPTED_COLUMNS,
  encrypt,
  decrypt,
  encryptBuffer,
  decryptBuffer,
  isEncrypted,
  encryptIds,
  contextFor,
};
