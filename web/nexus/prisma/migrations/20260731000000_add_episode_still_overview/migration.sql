-- Sinopse e still (backdrop horizontal) do episódio, vindos do TMDB.
-- "still" guarda só a URL de origem; a imagem em si é cacheada no MinIO na 1ª exibição.
ALTER TABLE "episodes" ADD COLUMN IF NOT EXISTS "overview" TEXT;
ALTER TABLE "episodes" ADD COLUMN IF NOT EXISTS "still" TEXT;
