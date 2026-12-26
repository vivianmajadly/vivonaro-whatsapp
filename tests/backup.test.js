// Nightly backups of the service's database: encrypted, restored exactly, and refused
// with a wrong key or into a database that already has data.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { writeBackup, readBackup, restoreBackup } = require("../src/services/backup");

test("backup: encrypted, restores exactly, refuses a wrong key and a database with data", async () => {
  const mongo = await MongoMemoryServer.create();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "wa-backup-"));
  const file = path.join(folder, "a.backup");
  const key = crypto.randomBytes(32).toString("hex");
  const client = await mongoose.createConnection(mongo.getUri()).asPromise();
  try {
    const source = client.useDb("live").db;
    await source.collection("clientapps").insertMany([{ slug: "swimivo", name: "Swimivo" }]);
    await source.collection("tenants").insertOne({ externalId: "c1", accessToken: "enc:secret-token", createdAt: new Date("2026-12-01") });
    const counts = await writeBackup(source, file, key);
    assert.equal(counts.clientapps, 1);
    assert.doesNotMatch(fs.readFileSync(file).toString("latin1"), /swimivo|secret-token/);
    await assert.rejects(readBackup(file, crypto.randomBytes(32).toString("hex")));

    const target = client.useDb("empty").db;
    await restoreBackup(target, file, key);
    const tenant = await target.collection("tenants").findOne({ externalId: "c1" });
    assert.equal(tenant.accessToken, "enc:secret-token");
    assert.ok(tenant.createdAt instanceof Date);
    await assert.rejects(restoreBackup(source, file, key));
  } finally {
    await client.close();
    await mongo.stop();
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
