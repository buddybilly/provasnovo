# Project memory

## Product intent & audience

- OdontoProvas IA: web platform for creating, managing, administering, and grading dental academic assessments.
- Primary users: professors (create/configure/grade exams), students (take exams).
- Core workflows: exam identification → configuration → question items → grading.
- AI question generation: supports batch generation with multiple LLM providers for comparative testing.

## Brand personality & voice

- Professional, academic, trustworthy clinical tone.
- UI copy in Brazilian Portuguese (pt-BR); keep labels/status messages consistent.

## Visual design & UX direction

- Stack: React + TypeScript (Vite), Supabase, Tailwind CSS, Lucide React icons; `@/` alias → `src/`.
- Design goal: production-quality, polished, not cookie-cutter (authoritative in `.bolt/prompt`).
- Patterns: editable tables for per-item config; real-time totals with green/red validation feedback; batch-fill controls as starting point before individual editing.
- Config page sections: quantities (objective/discursive), batch scoring per type, difficulty distribution, editable per-question table.
- Difficulty levels: Fácil, Média, Difícil — per-question selectors plus footer counts.
- Table columns: número, tipo (objetiva/discursiva), valor individual, dificuldade.
- QuestionGenerationPanel: provider selector (Gemini/Groq toggle) in both initial generation card and review header.

## Decisions, constraints & rationale

- Per-question scoring implemented via `question_items` JSONB column tied to exam ID; existing config fields preserved.
- Workflow: define quantities → "Gerar tabela de questões" → optional "Aplicar valores em lote" → individual editing.
- Total computed from table when populated; compared to max grade from assessment identification; save blocked on divergence.
- Batch scoring/difficulty fields retained as initial-fill defaults, not removed.
- Constraint: preserve existing config and data; no project rebuild.
- Build + typecheck must pass before delivering changes.
- **AI providers**: Google Gemini (default) + Groq as second provider; provider selected via request `provider` field ("gemini" | "groq").
- **Groq integration**: edge function routes to Groq using OpenAI-compatible endpoint (`api.groq.com/openai/v1/chat/completions`); default model `openai/gpt-oss-120b`, also testable with `openai/gpt-oss-20b`; model configurable via `GROQ_MODEL` secret.
- **Security**: GROQ_API_KEY stored as server secret only; never exposed to browser; edge function requires authenticated JWT session.
- **Stability constraints**: do not modify App.tsx, AuthContext.tsx, navigation, or existing data; do not replace Gemini before comparative tests conclude.
- Batch generation logic preserved; switching providers must not discard already-generated questions; duplicate questions must not be saved.
- Performance comparison metrics requested: per-batch time, total time, valid question count, errors — same prompts across both providers.

## Open questions & assumptions

- Assumed max grade lives in assessment identification step; per-question total must equal it exactly (no tolerance specified).
- Assumed `question_items` stores array of `{ number, type, score, difficulty }`; schema details inferred, not confirmed.
- No info yet on grading UI, student-facing exam taking, or how discursive answers are scored.
- No design tokens/theme details captured yet beyond Tailwind.
- Live comparative speed test not yet run — requires authenticated user session (JWT) that cannot be simulated server-side.
- Groq expected to be faster (3–10x) but real metrics pending; quality comparison not yet evaluated.
- `GROQ_MODEL` secret not yet exposed as a UI-selectable option for switching between `gpt-oss-120b` and `gpt-oss-20b` at runtime.