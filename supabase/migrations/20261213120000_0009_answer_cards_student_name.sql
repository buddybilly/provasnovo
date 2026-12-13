/*
# Nome manuscrito do aluno no cartão corrigido (correção em lote)

## Visão geral
Na correção em lote, a Gemini lê o nome manuscrito no cabeçalho da
folha e o professor confirma nome+nota antes de gravar. O nome
confirmado precisa ficar junto do registro da correção mesmo quando
o aluno não está cadastrado (student_id nulo).

## Tabelas modificadas
1. **answer_cards** — adiciona 1 coluna:
   - `student_name` (text): nome do aluno confirmado pelo professor
     na correção (manuscrito lido/editado, ou aluno cadastrado)

## Segurança
- Nenhuma nova tabela criada.
- RLS já habilitado em `answer_cards`; políticas existentes valem.
- Coluna nullable para preservar registros existentes.
- O app tolera a migração ainda não aplicada: se a coluna não
  existir, grava o nome em `notes` ("Aluno: X") e segue.
*/

ALTER TABLE answer_cards
  ADD COLUMN IF NOT EXISTS student_name text;
