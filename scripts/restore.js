// npm run restore -- <file>   needs RESTORE_MONGODB_URI (an EMPTY database) and BACKUP_KEY
// The address has its own name so that a restore can never land on the live database by mistake.
try { process.loadEnvFile(); } catch {} // .env when it exists (local runs)
const mongoose = require("mongoose");
const { restoreBackup } = require("../src/services/backup");

async function main() {
  const { RESTORE_MONGODB_URI, BACKUP_KEY } = process.env;
  const file = process.argv[2];
  if (!RESTORE_MONGODB_URI || !BACKUP_KEY || !file)
    throw new Error("Usage: npm run restore -- <file>, with RESTORE_MONGODB_URI and BACKUP_KEY set");
  try {
    await mongoose.connect(RESTORE_MONGODB_URI, { autoIndex: false, autoCreate: false });
    console.table(await restoreBackup(mongoose.connection.db, file, BACKUP_KEY));
    console.log("Restored. The server creates the indexes when it starts.");
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error("Restore failed:", error.message);
  process.exitCode = 1;
});
