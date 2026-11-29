-- AlterTable
ALTER TABLE "users" ADD COLUMN "steamId" TEXT,
ADD COLUMN "steamLinkedAt" TIMESTAMP(3),
ADD COLUMN "steamSyncedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "users_steamId_key" ON "users"("steamId");

-- AlterTable
ALTER TABLE "catalog_games" ADD COLUMN "steamAppId" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "catalog_games_steamAppId_key" ON "catalog_games"("steamAppId");
