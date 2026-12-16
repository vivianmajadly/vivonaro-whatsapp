const crypto = require("node:crypto");
const { config } = require("./config");

function key() {
  const hex = config().tokenKey;
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error("TOKEN_ENCRYPTION_KEY must be 64 hex characters");
  return Buffer.from(hex, "hex");
}

// AES-256-GCM; the context (e.g. the tenant id) is bound in, so a value
// copied to another record does not decrypt.
function encrypt(plain, context = "") {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(String(context)));
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(".");
}
function decrypt(sealed, context = "") {
  const [version, iv, tag, data] = String(sealed || "").split(".");
  if (version !== "v1" || !iv || !tag || !data) throw new Error("Invalid sealed value");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  decipher.setAAD(Buffer.from(String(context)));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

const sha256 = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");
const randomToken = (prefix = "", bytes = 32) => prefix + crypto.randomBytes(bytes).toString("base64url");

function hmac(secret, body) {
  return `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = { encrypt, decrypt, sha256, randomToken, hmac, safeEqual };
