/*
# ODONTOPROVAS IA - Esquema inicial do banco de dados

## Visão geral
Cria a estrutura inicial de tabelas para a plataforma ODONTOPROVAS IA,
um sistema de criação, gerenciamento, aplicação e correção de avaliações
acadêmicas de Odontologia. Esta migração estabelece a base de dados
multi-usuário (cada professor acessa apenas seus próprios dados) com
autenticação via Supabase Auth.

## Tabelas criadas

1. **profiles** — perfil do professor vinculado ao auth.users (nome completo, papel).
2. **institutions** — instituições de ensino cadastradas pelo professor.
3. **disciplines** — disciplinas de Odontologia. Inclui 22 disciplinas padrão
   (user_id = NULL, visíveis a todos) e permite disciplinas personalizadas
   por professor (user_id definido).
4. **classes** — turmas vinculadas a um professor e instituição.
5. **students** — alunos vinculados a uma turma.
6. **exams** — avaliações com identificação completa (nome, disciplina, semestre,
   ano, instituição, turma, data, professor).
7. **exam_configs** — configurações do gerador de IA por avaliação.
8. **questions** — banco de questões (objetivas e discursivas) por disciplina,
   conteúdo, dificuldade e tipo.
9. **alternatives** — cinco alternativas (A–E) por questão objetiva.
10. **answer_keys** — gabarito: alternativa correta + justificativa por questão.
11. **discursive_criteria** — critérios de correção discursiva (resposta esperada,
    critérios, pontuação).
12. **responses** — respostas dos alunos (objetivas e discursivas).
13. **answer_cards** — cartões-resposta para leitura óptica.
14. **documents** — metadados de PDFs gerados (prova, gabarito, cartão, espelho).
15. **question_usage_history** — histórico de utilização de questões em avaliações.
16. **institutional_headers** — modelos de cabeçalho institucional (logo, textos, campos).

## Segurança

- RLS habilitado em TODAS as tabelas.
- Políticas scoped por `auth.uid()` para tabelas de dados do professor.
- `disciplines` possui política híbrida: disciplinas padrão (user_id NULL) são
  visíveis a todos autenticados; disciplinas personalizadas são scoped por dono.
- Grants mínimos: apenas `authenticated` para tabelas de dados; `anon` não recebe
  acesso (o app exige login).
- Colunas de dono usam `DEFAULT auth.uid()` para que inserts do frontend funcionem.
*/

-- ============================================================
-- 1. profiles
-- ============================================================
CREATE TABLE IF NOT EXISTS profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  role text NOT NULL DEFAULT 'professor',
  avatar_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON profiles TO authenticated;

DROP POLICY IF EXISTS "profiles_select_own" ON profiles;
CREATE POLICY "profiles_select_own" ON profiles FOR SELECT
TO authenticated USING (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_insert_own" ON profiles;
CREATE POLICY "profiles_insert_own" ON profiles FOR INSERT
TO authenticated WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_update_own" ON profiles;
CREATE POLICY "profiles_update_own" ON profiles FOR UPDATE
TO authenticated USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_delete_own" ON profiles;
CREATE POLICY "profiles_delete_own" ON profiles FOR DELETE
TO authenticated USING (auth.uid() = id);

-- ============================================================
-- 2. institutions
-- ============================================================
CREATE TABLE IF NOT EXISTS institutions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  acronym text,
  logo_url text,
  address text,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE institutions ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON institutions TO authenticated;

DROP POLICY IF EXISTS "institutions_select_own" ON institutions;
CREATE POLICY "institutions_select_own" ON institutions FOR SELECT
TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "institutions_insert_own" ON institutions;
CREATE POLICY "institutions_insert_own" ON institutions FOR INSERT
TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "institutions_update_own" ON institutions;
CREATE POLICY "institutions_update_own" ON institutions FOR UPDATE
TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "institutions_delete_own" ON institutions;
CREATE POLICY "institutions_delete_own" ON institutions FOR DELETE
TO authenticated USING (auth.uid() = user_id);

-- ============================================================
-- 3. disciplines
-- ============================================================
CREATE TABLE IF NOT EXISTS disciplines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE disciplines ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON disciplines TO authenticated;

-- Disciplinas padrão (user_id NULL) visíveis a todos + personalizadas do dono
DROP POLICY IF EXISTS "disciplines_select" ON disciplines;
CREATE POLICY "disciplines_select" ON disciplines FOR SELECT
TO authenticated USING (user_id IS NULL OR user_id = auth.uid());

DROP POLICY IF EXISTS "disciplines_insert_own" ON disciplines;
CREATE POLICY "disciplines_insert_own" ON disciplines FOR INSERT
TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "disciplines_update_own" ON disciplines;
CREATE POLICY "disciplines_update_own" ON disciplines FOR UPDATE
TO authenticated USING (user_id = auth.uid()) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "disciplines_delete_own" ON disciplines;
CREATE POLICY "disciplines_delete_own" ON disciplines FOR DELETE
TO authenticated USING (user_id = auth.uid());

-- Seed das 22 disciplinas padrão de Odontologia
INSERT INTO disciplines (name) VALUES
  ('Anatomia'),
  ('Anatomia Dental'),
  ('Histologia'),
  ('Fisiologia'),
  ('Bioquímica'),
  ('Materiais Dentários'),
  ('Dentística'),
  ('Endodontia'),
  ('Periodontia'),
  ('Prótese Dentária'),
  ('Implantodontia'),
  ('Cirurgia Bucomaxilofacial'),
  ('Anestesiologia'),
  ('Radiologia Odontológica'),
  ('Estomatologia'),
  ('Patologia Bucal'),
  ('Odontopediatria'),
  ('Ortodontia'),
  ('Oclusão'),
  ('Saúde Coletiva'),
  ('Odontologia Legal'),
  ('Pacientes com Necessidades Especiais')
ON CONFLICT DO NOTHING;

-- ============================================================
-- 4. classes (turmas)
-- ============================================================
CREATE TABLE IF NOT EXISTS classes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  institution_id uuid REFERENCES institutions(id) ON DELETE SET NULL,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE classes ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON classes TO authenticated;

DROP POLICY IF EXISTS "classes_select_own" ON classes;
CREATE POLICY "classes_select_own" ON classes FOR SELECT
TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "classes_insert_own" ON classes;
CREATE POLICY "classes_insert_own" ON classes FOR INSERT
TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "classes_update_own" ON classes;
CREATE POLICY "classes_update_own" ON classes FOR UPDATE
TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "classes_delete_own" ON classes;
CREATE POLICY "classes_delete_own" ON classes FOR DELETE
TO authenticated USING (auth.uid() = user_id);

-- ============================================================
-- 5. students (alunos)
-- ============================================================
CREATE TABLE IF NOT EXISTS students (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  email text,
  registration text,
  class_id uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE students ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON students TO authenticated;

DROP POLICY IF EXISTS "students_select_own" ON students;
CREATE POLICY "students_select_own" ON students FOR SELECT
TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "students_insert_own" ON students;
CREATE POLICY "students_insert_own" ON students FOR INSERT
TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "students_update_own" ON students;
CREATE POLICY "students_update_own" ON students FOR UPDATE
TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "students_delete_own" ON students;
CREATE POLICY "students_delete_own" ON students FOR DELETE
TO authenticated USING (auth.uid() = user_id);

-- ============================================================
-- 6. exams (avaliações)
-- ============================================================
CREATE TABLE IF NOT EXISTS exams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  discipline_id uuid REFERENCES disciplines(id) ON DELETE SET NULL,
  semester text,
  academic_year text,
  institution_id uuid REFERENCES institutions(id) ON DELETE SET NULL,
  class_id uuid REFERENCES classes(id) ON DELETE SET NULL,
  exam_date date,
  professor_name text,
  max_score numeric(5,2) NOT NULL DEFAULT 10.00,
  status text NOT NULL DEFAULT 'rascunho',
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE exams ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON exams TO authenticated;

DROP POLICY IF EXISTS "exams_select_own" ON exams;
CREATE POLICY "exams_select_own" ON exams FOR SELECT
TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "exams_insert_own" ON exams;
CREATE POLICY "exams_insert_own" ON exams FOR INSERT
TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "exams_update_own" ON exams;
CREATE POLICY "exams_update_own" ON exams FOR UPDATE
TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "exams_delete_own" ON exams;
CREATE POLICY "exams_delete_own" ON exams FOR DELETE
TO authenticated USING (auth.uid() = user_id);

-- ============================================================
-- 7. exam_configs (configurações do gerador de IA)
-- ============================================================
CREATE TABLE IF NOT EXISTS exam_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  num_objective int NOT NULL DEFAULT 0,
  num_discursive int NOT NULL DEFAULT 0,
  difficulty text NOT NULL DEFAULT 'mista',
  contents text[],
  distribution jsonb,
  question_score numeric(5,2) NOT NULL DEFAULT 1.00,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE exam_configs ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON exam_configs TO authenticated;

DROP POLICY IF EXISTS "exam_configs_select_own" ON exam_configs;
CREATE POLICY "exam_configs_select_own" ON exam_configs FOR SELECT
TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "exam_configs_insert_own" ON exam_configs;
CREATE POLICY "exam_configs_insert_own" ON exam_configs FOR INSERT
TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "exam_configs_update_own" ON exam_configs;
CREATE POLICY "exam_configs_update_own" ON exam_configs FOR UPDATE
TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "exam_configs_delete_own" ON exam_configs;
CREATE POLICY "exam_configs_delete_own" ON exam_configs FOR DELETE
TO authenticated USING (auth.uid() = user_id);

-- ============================================================
-- 8. questions (banco de questões)
-- ============================================================
CREATE TABLE IF NOT EXISTS questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid REFERENCES exams(id) ON DELETE SET NULL,
  discipline_id uuid REFERENCES disciplines(id) ON DELETE SET NULL,
  content text NOT NULL,
  question_type text NOT NULL CHECK (question_type IN ('objetiva', 'discursiva')),
  difficulty text NOT NULL DEFAULT 'intermediaria',
  speciality text,
  contents text[],
  score numeric(5,2) NOT NULL DEFAULT 1.00,
  usage_count int NOT NULL DEFAULT 0,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE questions ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON questions TO authenticated;

DROP POLICY IF EXISTS "questions_select_own" ON questions;
CREATE POLICY "questions_select_own" ON questions FOR SELECT
TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "questions_insert_own" ON questions;
CREATE POLICY "questions_insert_own" ON questions FOR INSERT
TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "questions_update_own" ON questions;
CREATE POLICY "questions_update_own" ON questions FOR UPDATE
TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "questions_delete_own" ON questions;
CREATE POLICY "questions_delete_own" ON questions FOR DELETE
TO authenticated USING (auth.uid() = user_id);

-- ============================================================
-- 9. alternatives (alternativas A–E)
-- ============================================================
CREATE TABLE IF NOT EXISTS alternatives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (label IN ('A','B','C','D','E')),
  text text NOT NULL,
  is_correct boolean NOT NULL DEFAULT false,
  justification text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE alternatives ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON alternatives TO authenticated;

DROP POLICY IF EXISTS "alternatives_select_own" ON alternatives;
CREATE POLICY "alternatives_select_own" ON alternatives FOR SELECT
TO authenticated USING (
  EXISTS (SELECT 1 FROM questions WHERE questions.id = alternatives.question_id AND questions.user_id = auth.uid())
);

DROP POLICY IF EXISTS "alternatives_insert_own" ON alternatives;
CREATE POLICY "alternatives_insert_own" ON alternatives FOR INSERT
TO authenticated WITH CHECK (
  EXISTS (SELECT 1 FROM questions WHERE questions.id = alternatives.question_id AND questions.user_id = auth.uid())
);

DROP POLICY IF EXISTS "alternatives_update_own" ON alternatives;
CREATE POLICY "alternatives_update_own" ON alternatives FOR UPDATE
TO authenticated USING (
  EXISTS (SELECT 1 FROM questions WHERE questions.id = alternatives.question_id AND questions.user_id = auth.uid())
) WITH CHECK (
  EXISTS (SELECT 1 FROM questions WHERE questions.id = alternatives.question_id AND questions.user_id = auth.uid())
);

DROP POLICY IF EXISTS "alternatives_delete_own" ON alternatives;
CREATE POLICY "alternatives_delete_own" ON alternatives FOR DELETE
TO authenticated USING (
  EXISTS (SELECT 1 FROM questions WHERE questions.id = alternatives.question_id AND questions.user_id = auth.uid())
);

-- ============================================================
-- 10. answer_keys (gabaritos)
-- ============================================================
CREATE TABLE IF NOT EXISTS answer_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  correct_label text,
  expected_answer text,
  correction_criteria text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE answer_keys ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON answer_keys TO authenticated;

DROP POLICY IF EXISTS "answer_keys_select_own" ON answer_keys;
CREATE POLICY "answer_keys_select_own" ON answer_keys FOR SELECT
TO authenticated USING (
  EXISTS (SELECT 1 FROM exams WHERE exams.id = answer_keys.exam_id AND exams.user_id = auth.uid())
);

DROP POLICY IF EXISTS "answer_keys_insert_own" ON answer_keys;
CREATE POLICY "answer_keys_insert_own" ON answer_keys FOR INSERT
TO authenticated WITH CHECK (
  EXISTS (SELECT 1 FROM exams WHERE exams.id = answer_keys.exam_id AND exams.user_id = auth.uid())
);

DROP POLICY IF EXISTS "answer_keys_update_own" ON answer_keys;
CREATE POLICY "answer_keys_update_own" ON answer_keys FOR UPDATE
TO authenticated USING (
  EXISTS (SELECT 1 FROM exams WHERE exams.id = answer_keys.exam_id AND exams.user_id = auth.uid())
) WITH CHECK (
  EXISTS (SELECT 1 FROM exams WHERE exams.id = answer_keys.exam_id AND exams.user_id = auth.uid())
);

DROP POLICY IF EXISTS "answer_keys_delete_own" ON answer_keys;
CREATE POLICY "answer_keys_delete_own" ON answer_keys FOR DELETE
TO authenticated USING (
  EXISTS (SELECT 1 FROM exams WHERE exams.id = answer_keys.exam_id AND exams.user_id = auth.uid())
);

-- ============================================================
-- 11. discursive_criteria (critérios de correção discursiva)
-- ============================================================
CREATE TABLE IF NOT EXISTS discursive_criteria (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  criterion text NOT NULL,
  score numeric(5,2) NOT NULL DEFAULT 0.50,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE discursive_criteria ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON discursive_criteria TO authenticated;

DROP POLICY IF EXISTS "discursive_criteria_select_own" ON discursive_criteria;
CREATE POLICY "discursive_criteria_select_own" ON discursive_criteria FOR SELECT
TO authenticated USING (
  EXISTS (SELECT 1 FROM questions WHERE questions.id = discursive_criteria.question_id AND questions.user_id = auth.uid())
);

DROP POLICY IF EXISTS "discursive_criteria_insert_own" ON discursive_criteria;
CREATE POLICY "discursive_criteria_insert_own" ON discursive_criteria FOR INSERT
TO authenticated WITH CHECK (
  EXISTS (SELECT 1 FROM questions WHERE questions.id = discursive_criteria.question_id AND questions.user_id = auth.uid())
);

DROP POLICY IF EXISTS "discursive_criteria_update_own" ON discursive_criteria;
CREATE POLICY "discursive_criteria_update_own" ON discursive_criteria FOR UPDATE
TO authenticated USING (
  EXISTS (SELECT 1 FROM questions WHERE questions.id = discursive_criteria.question_id AND questions.user_id = auth.uid())
) WITH CHECK (
  EXISTS (SELECT 1 FROM questions WHERE questions.id = discursive_criteria.question_id AND questions.user_id = auth.uid())
);

DROP POLICY IF EXISTS "discursive_criteria_delete_own" ON discursive_criteria;
CREATE POLICY "discursive_criteria_delete_own" ON discursive_criteria FOR DELETE
TO authenticated USING (
  EXISTS (SELECT 1 FROM questions WHERE questions.id = discursive_criteria.question_id AND questions.user_id = auth.uid())
);

-- ============================================================
-- 12. responses (respostas dos alunos)
-- ============================================================
CREATE TABLE IF NOT EXISTS responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id uuid REFERENCES students(id) ON DELETE SET NULL,
  question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  selected_label text,
  discursive_answer text,
  score numeric(5,2),
  ai_feedback jsonb,
  approved boolean NOT NULL DEFAULT false,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE responses ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON responses TO authenticated;

DROP POLICY IF EXISTS "responses_select_own" ON responses;
CREATE POLICY "responses_select_own" ON responses FOR SELECT
TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "responses_insert_own" ON responses;
CREATE POLICY "responses_insert_own" ON responses FOR INSERT
TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "responses_update_own" ON responses;
CREATE POLICY "responses_update_own" ON responses FOR UPDATE
TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "responses_delete_own" ON responses;
CREATE POLICY "responses_delete_own" ON responses FOR DELETE
TO authenticated USING (auth.uid() = user_id);

-- ============================================================
-- 13. answer_cards (cartões-resposta)
-- ============================================================
CREATE TABLE IF NOT EXISTS answer_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id uuid REFERENCES students(id) ON DELETE SET NULL,
  marked_answers jsonb,
  scan_status text NOT NULL DEFAULT 'pendente',
  review_needed boolean NOT NULL DEFAULT false,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE answer_cards ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON answer_cards TO authenticated;

DROP POLICY IF EXISTS "answer_cards_select_own" ON answer_cards;
CREATE POLICY "answer_cards_select_own" ON answer_cards FOR SELECT
TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "answer_cards_insert_own" ON answer_cards;
CREATE POLICY "answer_cards_insert_own" ON answer_cards FOR INSERT
TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "answer_cards_update_own" ON answer_cards;
CREATE POLICY "answer_cards_update_own" ON answer_cards FOR UPDATE
TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "answer_cards_delete_own" ON answer_cards;
CREATE POLICY "answer_cards_delete_own" ON answer_cards FOR DELETE
TO authenticated USING (auth.uid() = user_id);

-- ============================================================
-- 14. documents (metadados de PDFs gerados)
-- ============================================================
CREATE TABLE IF NOT EXISTS documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  doc_type text NOT NULL CHECK (doc_type IN ('prova','gabarito','cartao','espelho')),
  file_url text,
  file_name text,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON documents TO authenticated;

DROP POLICY IF EXISTS "documents_select_own" ON documents;
CREATE POLICY "documents_select_own" ON documents FOR SELECT
TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "documents_insert_own" ON documents;
CREATE POLICY "documents_insert_own" ON documents FOR INSERT
TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "documents_update_own" ON documents;
CREATE POLICY "documents_update_own" ON documents FOR UPDATE
TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "documents_delete_own" ON documents;
CREATE POLICY "documents_delete_own" ON documents FOR DELETE
TO authenticated USING (auth.uid() = user_id);

-- ============================================================
-- 15. question_usage_history (histórico de utilização)
-- ============================================================
CREATE TABLE IF NOT EXISTS question_usage_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  used_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE question_usage_history ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON question_usage_history TO authenticated;

DROP POLICY IF EXISTS "question_usage_history_select_own" ON question_usage_history;
CREATE POLICY "question_usage_history_select_own" ON question_usage_history FOR SELECT
TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "question_usage_history_insert_own" ON question_usage_history;
CREATE POLICY "question_usage_history_insert_own" ON question_usage_history FOR INSERT
TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "question_usage_history_update_own" ON question_usage_history;
CREATE POLICY "question_usage_history_update_own" ON question_usage_history FOR UPDATE
TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "question_usage_history_delete_own" ON question_usage_history;
CREATE POLICY "question_usage_history_delete_own" ON question_usage_history FOR DELETE
TO authenticated USING (auth.uid() = user_id);

-- ============================================================
-- 16. institutional_headers (cabeçalho institucional)
-- ============================================================
CREATE TABLE IF NOT EXISTS institutional_headers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid REFERENCES institutions(id) ON DELETE SET NULL,
  logo_url text,
  header_text text,
  identification_fields text[],
  is_default boolean NOT NULL DEFAULT false,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE institutional_headers ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON institutional_headers TO authenticated;

DROP POLICY IF EXISTS "institutional_headers_select_own" ON institutional_headers;
CREATE POLICY "institutional_headers_select_own" ON institutional_headers FOR SELECT
TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "institutional_headers_insert_own" ON institutional_headers;
CREATE POLICY "institutional_headers_insert_own" ON institutional_headers FOR INSERT
TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "institutional_headers_update_own" ON institutional_headers;
CREATE POLICY "institutional_headers_update_own" ON institutional_headers FOR UPDATE
TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "institutional_headers_delete_own" ON institutional_headers;
CREATE POLICY "institutional_headers_delete_own" ON institutional_headers FOR DELETE
TO authenticated USING (auth.uid() = user_id);

-- ============================================================
-- Índices
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_exams_user_id ON exams(user_id);
CREATE INDEX IF NOT EXISTS idx_questions_user_id ON questions(user_id);
CREATE INDEX IF NOT EXISTS idx_questions_discipline_id ON questions(discipline_id);
CREATE INDEX IF NOT EXISTS idx_alternatives_question_id ON alternatives(question_id);
CREATE INDEX IF NOT EXISTS idx_students_class_id ON students(class_id);
CREATE INDEX IF NOT EXISTS idx_responses_exam_id ON responses(exam_id);
CREATE INDEX IF NOT EXISTS idx_documents_exam_id ON documents(exam_id);
CREATE INDEX IF NOT EXISTS idx_question_usage_question_id ON question_usage_history(question_id);