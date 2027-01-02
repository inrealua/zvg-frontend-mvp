// Explicit, additive initializer; does not modify Property or any cloud queue.
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient();
(async () => {
  if (decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.slice(1)) !== 'zvg_site') throw Error('Wrong database');
  if (process.argv[2] !== '--create-local-table') throw Error('Pass --create-local-table explicitly');
  await p.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS zvg_local_ai_job (
    propertyId VARCHAR(191) NOT NULL PRIMARY KEY, canonicalId VARCHAR(64) NOT NULL,
    region VARCHAR(2) NOT NULL, fingerprint VARCHAR(64) NOT NULL, status VARCHAR(24) NOT NULL,
    attempts INT NOT NULL DEFAULT 0, leaseToken VARCHAR(64) NULL, leaseUntil DATETIME(3) NULL,
    nextAttemptAt DATETIME(3) NULL, resultJson JSON NULL, errorCode VARCHAR(60) NULL,
    createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), updatedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX local_region_status (region,status), INDEX local_lease_until (leaseUntil)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await p.zvgLocalAiJob.count();
  console.log('[LOCAL_AI_TABLE_READY]');
})().catch(e=>{console.error('[LOCAL_AI_INIT_FAILED]',e.message);process.exitCode=1;}).finally(()=>p.$disconnect());
