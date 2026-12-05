-- ============================================================
-- 0006: professores da avaliação (um ou mais por prova)
-- + diretório de professores visível para seleção
-- ============================================================
-- Uma avaliação pode ter vários professores: o responsável
-- (exams.professor_name, mantido por compatibilidade) e outros
-- professores selecionados aqui, cadastrados no app ou apenas
-- informados pelo nome.
-- ============================================================

CREATE TABLE IF NOT EXISTS exam_professors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  professor_id uuid REFERENCES profiles(id) ON DELETE SET NULL,
  professor_name text NOT NULL,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT exam_professors_unique_name UNIQUE (exam_id, professor_name)
);

ALTER TABLE exam_professors ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON exam_professors TO authenticated;

DROP POLICY IF EXISTS "exam_professors_select_own" ON exam_professors;
CREATE POLICY "exam_professors_select_own" ON exam_professors FOR SELECT
TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "exam_professors_insert_own" ON exam_professors;
CREATE POLICY "exam_professors_insert_own" ON exam_professors FOR INSERT
TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "exam_professors_update_own" ON exam_professors;
CREATE POLICY "exam_professors_update_own" ON exam_professors FOR UPDATE
TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "exam_professors_delete_own" ON exam_professors;
CREATE POLICY "exam_professors_delete_own" ON exam_professors FOR DELETE
TO authenticated USING (auth.uid() = user_id);

-- Diretório de professores: qualquer professor autenticado pode ver
-- o nome dos demais professores (apenas role = 'professor'), para
-- poder incluí-los nas suas avaliações. O restante do perfil
-- continua restrito ao próprio usuário.
DROP POLICY IF EXISTS "profiles_select_professors" ON profiles;
CREATE POLICY "profiles_select_professors" ON profiles FOR SELECT
TO authenticated USING (role = 'professor');
