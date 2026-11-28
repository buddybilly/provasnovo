/*
# Cartão-Resposta OMR — colunas de processamento

## Visão geral
Adiciona colunas à tabela `answer_cards` para suportar o módulo de
leitura óptica (OMR) de cartões-resposta fotografados ou digitalizados.
As colunas registram metadados do processamento, respostas detectadas,
status de revisão e nota calculada.

## Tabelas modificadas
1. **answer_cards** — adiciona 8 colunas:
   - `card_version` (text): versão do modelo do cartão (ex.: "1.0")
   - `detected_qr_payload` (text): payload lido do QR Code
   - `processed_image_url` (text): URL da imagem processada/anotada
   - `processed_at` (timestamptz): momento do processamento OMR
   - `omr_confidence` (numeric): confiança média do processamento (0-1)
   - `final_score` (numeric(5,2)): nota final após confirmação do professor
   - `confirmed_at` (timestamptz): momento da confirmação do professor
   - `notes` (text): observações do professor durante a revisão

## Segurança
- Nenhuma nova tabela criada.
- RLS já habilitado em `answer_cards`.
- Nenhum privilégio novo concedido — as políticas existentes continuam válidas.
- Todas as colunas são nullable para preservar registros existentes.
*/

ALTER TABLE answer_cards
  ADD COLUMN IF NOT EXISTS card_version text,
  ADD COLUMN IF NOT EXISTS detected_qr_payload text,
  ADD COLUMN IF NOT EXISTS processed_image_url text,
  ADD COLUMN IF NOT EXISTS processed_at timestamptz,
  ADD COLUMN IF NOT EXISTS omr_confidence numeric(3,2),
  ADD COLUMN IF NOT EXISTS final_score numeric(5,2),
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS notes text;
