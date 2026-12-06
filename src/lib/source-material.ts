/**
 * Extração de texto de materiais de base (PDF, PPTX, DOCX, TXT/MD) no navegador,
 * para uso como contexto na geração de questões por IA.
 * Nada é enviado a servidores de terceiros: a extração é 100% local.
 */

export type SourceMaterialKind = 'pdf' | 'pptx' | 'docx' | 'txt';

export type SourceMaterialFile = {
  id: string;
  name: string;
  kind: SourceMaterialKind;
  charCount: number;
  text: string;
};

/** Limite enviado à edge function (também aplicado lá, por segurança). */
export const MAX_SOURCE_MATERIAL_CHARS = 12000;

export const ACCEPTED_EXTENSIONS = ['.pdf', '.pptx', '.docx', '.txt', '.md'];

export function kindFromFileName(name: string): SourceMaterialKind | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.pptx')) return 'pptx';
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.txt') || lower.endsWith('.md')) return 'txt';
  return null;
}

export function kindLabel(kind: SourceMaterialKind): string {
  switch (kind) {
    case 'pdf': return 'PDF';
    case 'pptx': return 'PowerPoint';
    case 'docx': return 'Word';
    case 'txt': return 'Texto';
  }
}

export function combineSourceMaterial(files: SourceMaterialFile[]): string {
  return files
    .map((f) => `--- Material: ${f.name} ---\n${f.text}`)
    .join('\n\n');
}

/**
 * Divide o material combinado em trechos, um por lote de geração, para que
 * todo o conteúdo enviado seja usado. Antes, o texto combinado era cortado
 * em MAX_SOURCE_MATERIAL_CHARS e só o começo do primeiro arquivo chegava à
 * IA — os demais arquivos eram ignorados e as questões não vinham dos
 * materiais. Se o material total couber no limite, todos os lotes recebem o
 * texto completo; senão, cada lote recebe um trecho diferente do conteúdo,
 * cortado em quebra de parágrafo, linha, frase ou palavra, perto do ponto
 * ideal para manter os trechos equilibrados. Nenhum trecho passa de
 * MAX_SOURCE_MATERIAL_CHARS. (Se o total passar de lotes × 12000
 * caracteres, o excedente final não é enviado.)
 */
export function splitSourceMaterialForBatches(files: SourceMaterialFile[], batchCount: number): string[] {
  const combined = combineSourceMaterial(files);
  if (!combined) return [];
  if (combined.length <= MAX_SOURCE_MATERIAL_CHARS || batchCount <= 1) {
    return [combined.slice(0, MAX_SOURCE_MATERIAL_CHARS)];
  }
  const total = combined.length;
  const part = total / batchCount;
  const tolerance = Math.max(1000, part * 0.4);
  const chunks: string[] = [];
  let start = 0;
  for (let i = 0; i < batchCount; i++) {
    if (start >= total) break;
    if (i === batchCount - 1) {
      chunks.push(combined.slice(start, start + MAX_SOURCE_MATERIAL_CHARS));
      break;
    }
    const idealEnd = Math.round(part * (i + 1));
    const maxEnd = Math.min(start + MAX_SOURCE_MATERIAL_CHARS, total);
    const cut = findCutPoint(combined, start, idealEnd, maxEnd, tolerance);
    chunks.push(combined.slice(start, cut).trim());
    start = cut;
  }
  return chunks.filter((c) => c.length > 0);
}

function findCutPoint(
  text: string,
  start: number,
  idealEnd: number,
  maxEnd: number,
  tolerance: number,
): number {
  const lo = start + 500;
  for (const sep of ['\n\n', '\n', '. ', ' ']) {
    let best = -1;
    let bestDist = Infinity;
    const consider = (pos: number) => {
      if (pos > start && pos >= lo && pos <= maxEnd) {
        const d = Math.abs(pos - idealEnd);
        if (d < bestDist) {
          best = pos;
          bestDist = d;
        }
      }
    };
    const before = text.lastIndexOf(sep, Math.min(idealEnd, maxEnd));
    if (before >= 0) consider(before + sep.length);
    const after = text.indexOf(sep, Math.min(idealEnd, maxEnd));
    if (after !== -1) consider(after + sep.length);
    if (best !== -1 && bestDist <= tolerance) return best;
  }
  return Math.min(Math.max(idealEnd, start + 1), maxEnd);
}

async function extractPdfText(arrayBuffer: ArrayBuffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist');
  const pdfjsLib = pdfjs as unknown as {
    getDocument: (args: { data: ArrayBuffer }) => { promise: Promise<{
      numPages: number;
      getPage: (n: number) => Promise<{ getTextContent: () => Promise<{ items: { str?: string }[] }> }>;
    }> };
    GlobalWorkerOptions: { workerSrc: string };
    version: string;
  };
  pdfjsLib.GlobalWorkerOptions.workerSrc = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.min.mjs`;
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => item.str ?? '').join(' '));
  }
  return pages.join('\n');
}

async function extractDocxText(arrayBuffer: ArrayBuffer): Promise<string> {
  const mammoth = await import('mammoth');
  const result = await mammoth.extractRawText({ arrayBuffer });
  return result.value;
}

async function extractPptxText(arrayBuffer: ArrayBuffer): Promise<string> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(arrayBuffer);
  const slideNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml$/)?.[1] ?? 0);
      const nb = Number(b.match(/slide(\d+)\.xml$/)?.[1] ?? 0);
      return na - nb;
    });
  const slides: string[] = [];
  for (const name of slideNames) {
    const xml = await zip.files[name].async('string');
    const texts: string[] = [];
    const re = /<a:t>([^<]*)<\/a:t>/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(xml)) !== null) {
      texts.push(match[1]);
    }
    slides.push(texts.join(' '));
  }
  return slides.join('\n');
}

export async function extractTextFromFile(file: File): Promise<string> {
  const kind = kindFromFileName(file.name);
  if (!kind) {
    throw new Error(`Formato não suportado: ${file.name}. Use PDF, PPTX, DOCX, TXT ou MD.`);
  }
  const arrayBuffer = await file.arrayBuffer();
  let text: string;
  if (kind === 'pdf') text = await extractPdfText(arrayBuffer);
  else if (kind === 'docx') text = await extractDocxText(arrayBuffer);
  else if (kind === 'pptx') text = await extractPptxText(arrayBuffer);
  else text = await file.text();
  // Normaliza espaços em branco sem perder a estrutura de parágrafos.
  return text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}
