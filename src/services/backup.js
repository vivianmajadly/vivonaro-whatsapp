// Encrypted backups of the whole database, and restoring them.
// File: "SWBK1" | salt (16) | iv (12) | gzip of JSON lines, AES-256-GCM | tag (16)
const crypto = require("crypto");
const fs = require("fs");
const zlib = require("zlib");
const readline = require("readline");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");
const { EJSON } = require("mongoose").mongo.BSON;

const MAGIC = Buffer.from("SWBK1");
const HEADER = MAGIC.length + 16 + 12;
const TAG = 16;

function keyFrom(secret, salt) {
  if (!secret || secret.length < 32) throw new Error("BACKUP_KEY must be at least 32 characters");
  return crypto.scryptSync(secret, salt, 32);
}

// Every line is an array, so a document can never be mistaken for a marker.
async function* lines(db, counts) {
  const collections = await db.listCollections({ type: "collection" }, { nameOnly: true }).toArray();
  for (const { name } of collections.filter((c) => !c.name.startsWith("system."))) {
    counts[name] = 0;
    yield `${JSON.stringify(["collection", name])}\n`;
    for await (const document of db.collection(name).find()) {
      counts[name]++;
      yield `${EJSON.stringify(["document", document], { relaxed: false })}\n`;
    }
  }
  // Last line: a file that stops early is noticed.
  yield `${JSON.stringify(["end", JSON.stringify(counts)])}\n`;
}

async function writeBackup(db, file, secret) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyFrom(secret, salt), iv);
  const counts = {};
  const out = fs.createWriteStream(file, { flags: "wx", mode: 0o600 });
  out.write(Buffer.concat([MAGIC, salt, iv]));
  await pipeline(Readable.from(lines(db, counts)), zlib.createGzip(), cipher, out);
  await fs.promises.appendFile(file, cipher.getAuthTag());
  return counts;
}

/** Reads the whole file, calling onDocument(collection, document). Returns the counts. */
async function readBackup(file, secret, onDocument = () => {}) {
  const { size } = await fs.promises.stat(file);
  const header = Buffer.alloc(HEADER);
  const tag = Buffer.alloc(TAG);
  const handle = await fs.promises.open(file);
  try {
    await handle.read(header, 0, HEADER, 0);
    await handle.read(tag, 0, TAG, Math.max(0, size - TAG));
  } finally {
    await handle.close();
  }
  if (size <= HEADER + TAG || !header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Not a SWIMIVO backup");
  const salt = header.subarray(MAGIC.length, MAGIC.length + 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", keyFrom(secret, salt), header.subarray(MAGIC.length + 16));
  decipher.setAuthTag(tag);
  const counts = {};
  let end = "";
  await pipeline(
    fs.createReadStream(file, { start: HEADER, end: size - TAG - 1 }),
    decipher,
    zlib.createGunzip(),
    async (source) => {
      let collection = "";
      for await (const line of readline.createInterface({ input: source, crlfDelay: Infinity })) {
        const [kind, value] = EJSON.parse(line, { relaxed: false });
        if (kind === "collection") counts[(collection = value)] = 0;
        else if (kind === "end") end = value;
        else {
          counts[collection]++;
          await onDocument(collection, value);
        }
      }
    },
  );
  if (end !== JSON.stringify(counts)) throw new Error("The backup is incomplete");
  return counts;
}

/** Only into an empty database, and only after the whole file was checked. */
async function restoreBackup(db, file, secret) {
  if ((await db.listCollections().toArray()).length) throw new Error("The target database is not empty");
  await readBackup(file, secret);
  let name = "";
  let batch = [];
  const flush = async () => {
    if (batch.length) await db.collection(name).insertMany(batch);
    batch = [];
  };
  const counts = await readBackup(file, secret, async (collection, document) => {
    if (collection !== name || batch.length >= 200) await flush();
    name = collection;
    batch.push(document);
  });
  await flush();
  return counts;
}

module.exports = { writeBackup, readBackup, restoreBackup };
