/*
# Ajuste da tabela exam_configs para configuração flexível

## Visão geral
Adiciona colunas à tabela `exam_configs` para permitir que o professor defina
pontuações diferentes entre questões objetivas e discursivas, e distribua as
questões por nível de dificuldade (fácil, média, difícil) com contagens
individuais. Isso substitui o modelo anterior de um único valor de pontuação
e um único nível de dificuldade para toda a avaliação.

## Tabelas modificadas

### exam_configs
- **score_objective** (numeric, default 1.00): pontuação de cada questão objetiva.
- **score_discursive** (numeric, default 1.00): pontuação de cada questão discursiva.
- **num_easy** (int, default 0): quantidade de questões fáceis.
- **num_medium** (int, default 0): quantidade de questões médias.
- **num_hard** (int, default 0): quantidade de questões difíceis.

## Notas
- As colunas existentes `question_score` e `difficulty` são preservadas para
  compatibilidade com dados já cadastrados. A aplicação passará a utilizar as
  novas colunas.
- Nenhum dado existente é alterado ou removido.
- RLS e políticas já estão configurados na tabela; nenhuma alteração de
  segurança é necessária.
*/

ALTER TABLE exam_configs
  ADD COLUMN IF NOT EXISTS score_objective numeric(5,2) NOT NULL DEFAULT 1.00,
  ADD COLUMN IF NOT EXISTS score_discursive numeric(5,2) NOT NULL DEFAULT 1.00,
  ADD COLUMN IF NOT EXISTS num_easy int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS num_medium int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS num_hard int NOT NULL DEFAULT 0;
