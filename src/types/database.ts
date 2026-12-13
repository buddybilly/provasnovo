export type Discipline = {
  id: string;
  name: string;
  user_id: string | null;
  created_at: string;
};

export type Institution = {
  id: string;
  name: string;
  acronym: string | null;
  logo_url: string | null;
  address: string | null;
  user_id: string;
  created_at: string;
};

export type ClassRoom = {
  id: string;
  name: string;
  institution_id: string | null;
  user_id: string;
  created_at: string;
};

export type Student = {
  id: string;
  name: string;
  email: string | null;
  registration: string | null;
  class_id: string;
  user_id: string;
  created_at: string;
};

export type Exam = {
  id: string;
  name: string;
  discipline_id: string | null;
  semester: string | null;
  academic_year: string | null;
  institution_id: string | null;
  class_id: string | null;
  exam_date: string | null;
  professor_name: string | null;
  max_score: number;
  status: string;
  user_id: string;
  created_at: string;
  updated_at: string;
};

export type ExamConfig = {
  id: string;
  exam_id: string;
  num_objective: number;
  num_discursive: number;
  difficulty: string;
  contents: string[] | null;
  distribution: Record<string, unknown> | null;
  question_score: number;
  score_objective: number;
  score_discursive: number;
  num_easy: number;
  num_medium: number;
  num_hard: number;
  question_items: QuestionItem[] | null;
  user_id: string;
  created_at: string;
};

export type QuestionItem = {
  index: number;
  type: 'objetiva' | 'discursiva';
  score: string;
  difficulty: 'facil' | 'intermediaria' | 'avancada';
};

export type Question = {
  id: string;
  exam_id: string | null;
  discipline_id: string | null;
  content: string;
  question_type: 'objetiva' | 'discursiva';
  difficulty: string;
  speciality: string | null;
  contents: string[] | null;
  score: number;
  usage_count: number;
  user_id: string;
  created_at: string;
};

export type Alternative = {
  id: string;
  question_id: string;
  label: 'A' | 'B' | 'C' | 'D' | 'E';
  text: string;
  is_correct: boolean;
  justification: string | null;
  created_at: string;
};

export type AnswerKey = {
  id: string;
  exam_id: string;
  question_id: string;
  correct_label: string | null;
  expected_answer: string | null;
  correction_criteria: string | null;
  created_at: string;
};

export type DiscursiveCriterion = {
  id: string;
  question_id: string;
  criterion: string;
  score: number;
  created_at: string;
};

export type Response = {
  id: string;
  exam_id: string;
  student_id: string | null;
  question_id: string;
  selected_label: string | null;
  discursive_answer: string | null;
  score: number | null;
  ai_feedback: Record<string, unknown> | null;
  approved: boolean;
  user_id: string;
  created_at: string;
};

export type AnswerCard = {
  id: string;
  exam_id: string;
  student_id: string | null;
  marked_answers: Record<string, unknown> | null;
  scan_status: string;
  review_needed: boolean;
  user_id: string;
  created_at: string;
  card_version: string | null;
  detected_qr_payload: string | null;
  processed_image_url: string | null;
  processed_at: string | null;
  omr_confidence: number | null;
  final_score: number | null;
  confirmed_at: string | null;
  notes: string | null;
  /** Nome confirmado na correção em lote (migração 0009). */
  student_name?: string | null;
};

export type Document = {
  id: string;
  exam_id: string;
  doc_type: 'prova' | 'gabarito' | 'cartao' | 'espelho';
  file_url: string | null;
  file_name: string | null;
  user_id: string;
  created_at: string;
};

export type QuestionUsageHistory = {
  id: string;
  question_id: string;
  exam_id: string;
  user_id: string;
  used_at: string;
};

export type InstitutionalHeader = {
  id: string;
  institution_id: string | null;
  logo_url: string | null;
  header_text: string | null;
  identification_fields: string[] | null;
  is_default: boolean;
  user_id: string;
  created_at: string;
};

export type ExamQuestion = {
  id: string;
  exam_id: string;
  question_id: string;
  score: number;
  order_index: number;
  user_id: string;
  created_at: string;
};

export type GeneratedAlternative = {
  label: string;
  text: string;
  is_correct: boolean;
};

/**
 * De onde veio uma questão pendente na montagem da prova. A IA gera ('ia'),
 * o colega envia pronta ('material-recebido'), o professor escreve
 * ('manual') ou ela vem do PDF importado ('importado-pdf'). Serve para o
 * painel saber quais questões pendentes a IA pode regenerar e quais estão
 * sem gabarito. Não é salvo no banco.
 */
export type QuestionSource = 'ia' | 'material-recebido' | 'manual' | 'importado-pdf';

/**
 * Questão lida do material recebido (colegas), já na forma de revisão:
 * GeneratedQuestion + selo de gabarito. `answerKeySource: 'enviado'` marca
 * as que tiveram o gabarito casado com o gabarito enviado (campo colado,
 * arquivo separado ou seção embutida no texto) — e não apenas detectado
 * pela IA no texto das questões.
 */
export type ReceivedQuestion = GeneratedQuestion & {
  has_answer_key: boolean;
  answerKeySource?: 'enviado';
};

export type GeneratedObjective = {
  index: number;
  type: 'objetiva';
  content: string;
  alternatives: GeneratedAlternative[];
  justification: string;
  difficulty: string;
  score: string;
  source?: QuestionSource;
};

export type GeneratedDiscursive = {
  index: number;
  type: 'discursiva';
  content: string;
  expected_answer: string;
  correction_criteria: string;
  difficulty: string;
  score: string;
  source?: QuestionSource;
};

export type GeneratedQuestion = GeneratedObjective | GeneratedDiscursive;

export type Profile = {
  id: string;
  full_name: string;
  role: string;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
};

export type ExamProfessor = {
  id: string;
  exam_id: string;
  professor_id: string | null;
  professor_name: string;
  user_id: string;
  created_at: string;
};
