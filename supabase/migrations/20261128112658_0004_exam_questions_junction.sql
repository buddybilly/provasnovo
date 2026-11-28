/*
# Create exam_questions junction table for question reuse across exams

## Purpose
The questions table currently has a single `exam_id` column, meaning each question
can only belong to one exam. To allow reusing the same question in multiple exams
without duplicating content, we introduce a junction table `exam_questions`.

## Changes

### New Table: exam_questions
- `id` (uuid, PK, default gen_random_uuid())
- `exam_id` (uuid, NOT NULL, FK to exams.id ON DELETE CASCADE)
- `question_id` (uuid, NOT NULL, FK to questions.id ON DELETE CASCADE)
- `score` (numeric, NOT NULL, default 1.00) — the point value of this question in THIS exam
- `order_index` (integer, NOT NULL, default 0) — position within the exam
- `created_at` (timestamptz, default now())
- `user_id` (uuid, NOT NULL, default auth.uid()) — owner
- UNIQUE constraint on (exam_id, question_id) to prevent duplicate linkages

### Data Migration
Existing questions with `exam_id` are linked into `exam_questions` so no data is lost.
The `questions.exam_id` column is preserved (nullable) for backward compatibility.

### Security
- RLS enabled on `exam_questions`
- CRUD policies scoped to `authenticated` users owning the question or exam
- Grants to `authenticated` only
- Index on `exam_id` and `question_id` for query performance

### Important Notes
1. `questions.exam_id` remains nullable for backward compatibility but new questions
   will set `exam_id = NULL` and use the junction table instead.
2. The migration is idempotent — safe to re-run.
3. Existing question data is preserved and linked via the junction table.
*/

CREATE TABLE IF NOT EXISTS exam_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  score numeric NOT NULL DEFAULT 1.00,
  order_index integer NOT NULL DEFAULT 0,
  user_id uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (exam_id, question_id)
);

ALTER TABLE exam_questions ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON exam_questions TO authenticated;

CREATE INDEX IF NOT EXISTS idx_exam_questions_exam_id ON exam_questions(exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_questions_question_id ON exam_questions(question_id);

DROP POLICY IF EXISTS "exam_questions_select_own" ON exam_questions;
CREATE POLICY "exam_questions_select_own"
ON exam_questions FOR SELECT
TO authenticated
USING (
  EXISTS (SELECT 1 FROM exams WHERE exams.id = exam_questions.exam_id AND exams.user_id = auth.uid())
);

DROP POLICY IF EXISTS "exam_questions_insert_own" ON exam_questions;
CREATE POLICY "exam_questions_insert_own"
ON exam_questions FOR INSERT
TO authenticated
WITH CHECK (
  EXISTS (SELECT 1 FROM exams WHERE exams.id = exam_questions.exam_id AND exams.user_id = auth.uid())
  AND EXISTS (SELECT 1 FROM questions WHERE questions.id = exam_questions.question_id AND questions.user_id = auth.uid())
);

DROP POLICY IF EXISTS "exam_questions_update_own" ON exam_questions;
CREATE POLICY "exam_questions_update_own"
ON exam_questions FOR UPDATE
TO authenticated
USING (
  EXISTS (SELECT 1 FROM exams WHERE exams.id = exam_questions.exam_id AND exams.user_id = auth.uid())
)
WITH CHECK (
  EXISTS (SELECT 1 FROM exams WHERE exams.id = exam_questions.exam_id AND exams.user_id = auth.uid())
);

DROP POLICY IF EXISTS "exam_questions_delete_own" ON exam_questions;
CREATE POLICY "exam_questions_delete_own"
ON exam_questions FOR DELETE
TO authenticated
USING (
  EXISTS (SELECT 1 FROM exams WHERE exams.id = exam_questions.exam_id AND exams.user_id = auth.uid())
);

-- Migrate existing questions: create junction rows for questions that have exam_id
INSERT INTO exam_questions (exam_id, question_id, score, user_id, order_index)
SELECT q.exam_id, q.id, q.score, q.user_id, 0
FROM questions q
WHERE q.exam_id IS NOT NULL
ON CONFLICT (exam_id, question_id) DO NOTHING;
