// npm run backup [folder]   needs MONGODB_URI and BACKUP_KEY
try { process.loadEnvFile(); } catch {} // .env when it exists (local runs)
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const { writeBackup, readBackup } = require("../src/services/backup");

async function main() {
  const { MONGODB_URI, BACKUP_KEY } = process.env;
  if (!MONGODB_URI || !BACKUP_KEY) throw new Error("Set MONGODB_URI and BACKUP_KEY");
  const folder = path.resolve(process.argv[2] || "backups");
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `whatsapp-${new Date().toISOString().replace(/[:.]/g, "-")}.backup`);
  try {
    await mongoose.connect(MONGODB_URI, { autoIndex: false, autoCreate: false });
    const counts = await writeBackup(mongoose.connection.db, file, BACKUP_KEY);
    if (!counts.clientapps) throw new Error("No apps found: is MONGODB_URI the right database?");
    await readBackup(file, BACKUP_KEY); // opens it again, to be sure it can be restored
    console.log(`Backup is ready and checked: ${file}`);
    console.table(counts);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error("Backup failed:", error.message);
  process.exitCode = 1;
});
