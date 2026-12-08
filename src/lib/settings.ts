export type AiProvider = 'gemini' | 'groq' | 'openrouter' | 'nvidia';

export const PROVIDER_LABELS: Record<AiProvider, string> = {
  gemini: 'Gemini',
  groq: 'Groq',
  openrouter: 'OpenRouter',
  nvidia: 'NVIDIA NIM',
};
export type Difficulty = 'facil' | 'intermediaria' | 'avancada';

export type OdontoSettings = {
  aiProvider: AiProvider;
  defaultDifficulty: Difficulty;
  defaultMaxScore: number;
  defaultInstitutionId: string | null;
};

export const SETTINGS_KEY = 'odonto_settings';

export const DEFAULT_SETTINGS: OdontoSettings = {
  aiProvider: 'groq',
  defaultDifficulty: 'intermediaria',
  defaultMaxScore: 10,
  defaultInstitutionId: null,
};

function isAiProvider(value: unknown): value is AiProvider {
  return value === 'gemini' || value === 'groq' || value === 'openrouter' || value === 'nvidia';
}

function isDifficulty(value: unknown): value is Difficulty {
  return value === 'facil' || value === 'intermediaria' || value === 'avancada';
}

export function loadSettings(): OdontoSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_SETTINGS };
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<OdontoSettings>;
    return {
      aiProvider: isAiProvider(parsed.aiProvider) ? parsed.aiProvider : DEFAULT_SETTINGS.aiProvider,
      defaultDifficulty: isDifficulty(parsed.defaultDifficulty)
        ? parsed.defaultDifficulty
        : DEFAULT_SETTINGS.defaultDifficulty,
      defaultMaxScore:
        typeof parsed.defaultMaxScore === 'number' &&
        Number.isFinite(parsed.defaultMaxScore) &&
        parsed.defaultMaxScore > 0
          ? parsed.defaultMaxScore
          : DEFAULT_SETTINGS.defaultMaxScore,
      defaultInstitutionId:
        typeof parsed.defaultInstitutionId === 'string' && parsed.defaultInstitutionId
          ? parsed.defaultInstitutionId
          : null,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(partial: Partial<OdontoSettings>): OdontoSettings {
  const next: OdontoSettings = { ...loadSettings(), ...partial };
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  }
  return next;
}
