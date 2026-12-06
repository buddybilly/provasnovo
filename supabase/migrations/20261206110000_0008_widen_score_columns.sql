-- 0008: ampliar as colunas de nota de numeric(5,2) (máx. 999,99) para numeric(10,2)
-- para aceitar avaliações com nota máxima maior, ex.: 4000 pontos.
-- A nota máxima de uma avaliação escala todas as notas ligadas a ela
-- (nota por questão, critérios discursivos, respostas e nota final do aluno),
-- por isso todas as colunas de nota são ampliadas juntas.
-- omr_confidence (numeric(3,2), confiança de 0 a 1) NÃO é nota: fica como está.

ALTER TABLE public.exams ALTER COLUMN max_score TYPE numeric(10,2);
ALTER TABLE public.exam_configs ALTER COLUMN question_score TYPE numeric(10,2);
ALTER TABLE public.exam_configs ALTER COLUMN score_objective TYPE numeric(10,2);
ALTER TABLE public.exam_configs ALTER COLUMN score_discursive TYPE numeric(10,2);
ALTER TABLE public.questions ALTER COLUMN score TYPE numeric(10,2);
ALTER TABLE public.discursive_criteria ALTER COLUMN score TYPE numeric(10,2);
ALTER TABLE public.responses ALTER COLUMN score TYPE numeric(10,2);
ALTER TABLE public.answer_cards ALTER COLUMN final_score TYPE numeric(10,2);
