-- Coluna "tags" no item da biblioteca: rótulos de áudio/legenda exibidos no card
-- Formato: "Dublado<audio>,Leg EN<legenda>,Leg PT<legenda>"
ALTER TABLE "library_items" ADD COLUMN IF NOT EXISTS "tags" TEXT;
