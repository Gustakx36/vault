-- CreateTable
CREATE TABLE "users" (
    "id" SERIAL NOT NULL,
    "username" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'user',
    "access_folders" JSONB,
    "access_videos" JSONB,
    "prefs" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "watch_progress" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "item_key" TEXT NOT NULL,
    "item_title" TEXT NOT NULL,
    "item_type" TEXT NOT NULL,
    "item_poster" TEXT,
    "episode_url" TEXT NOT NULL,
    "episode_name" TEXT NOT NULL,
    "position" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "duration" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "watch_progress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "library_items" (
    "id" SERIAL NOT NULL,
    "item_key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "pt_title" TEXT,
    "original_title" TEXT,
    "use_original_title" BOOLEAN NOT NULL DEFAULT false,
    "type" TEXT NOT NULL,
    "stream_type" TEXT NOT NULL DEFAULT 'normal',
    "tmdb_id" INTEGER,
    "poster" TEXT,
    "backdrop" TEXT,
    "overview" TEXT,
    "rating" DOUBLE PRECISION,
    "year" TEXT,
    "genres" TEXT,
    "episode_count" INTEGER NOT NULL DEFAULT 0,
    "episodes_json" JSONB,
    "image_version" INTEGER NOT NULL DEFAULT 0,
    "saved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "library_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "episodes" (
    "id" SERIAL NOT NULL,
    "item_key" TEXT NOT NULL,
    "episode_url" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tmdb_name" TEXT,
    "season" TEXT,
    "ep_index" INTEGER NOT NULL DEFAULT 0,
    "saved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "episodes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- CreateIndex
CREATE INDEX "watch_progress_user_id_updated_at_idx" ON "watch_progress"("user_id", "updated_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "watch_progress_user_id_episode_url_key" ON "watch_progress"("user_id", "episode_url");

-- CreateIndex
CREATE UNIQUE INDEX "library_items_item_key_key" ON "library_items"("item_key");

-- CreateIndex
CREATE INDEX "library_items_type_idx" ON "library_items"("type");

-- CreateIndex
CREATE UNIQUE INDEX "episodes_episode_url_key" ON "episodes"("episode_url");

-- CreateIndex
CREATE INDEX "episodes_item_key_idx" ON "episodes"("item_key");

-- AddForeignKey
ALTER TABLE "watch_progress" ADD CONSTRAINT "watch_progress_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "episodes" ADD CONSTRAINT "episodes_item_key_fkey" FOREIGN KEY ("item_key") REFERENCES "library_items"("item_key") ON DELETE CASCADE ON UPDATE CASCADE;
