/*
# Adicionar coluna question_items à tabela exam_configs

## Visão geral
Adiciona uma coluna JSONB `question_items` à tabela `exam_configs` para armazenar
a configuração individual de cada questão (número, tipo, valor individual e
dificuldade), permitindo que o professor personalize a pontuação de cada questão
independentemente após definir as quantidades em lote.

## Tabelas modificadas

### exam_configs
- **question_items** (jsonb, nullable): array de objetos com a configuração
  individual de cada questão. Cada objeto contém:
  - `index` (int): número da questão (1-based)
  - `type` (text): "objetiva" ou "discursiva"
  - `score` (numeric): valor individual da questão
  - `difficulty` (text): "facil", "intermediaria" ou "avancada"

## Notas
- Coluna adicional, sem alterar dados existentes.
- Configurações já salvas continuam funcionando; `question_items` será null
  para configs anteriores e será preenchido ao salvar a nova versão.
- Nenhuma alteração de RLS ou políticas necessária.
*/

ALTER TABLE exam_configs
  ADD COLUMN IF NOT EXISTS question_items jsonb;
