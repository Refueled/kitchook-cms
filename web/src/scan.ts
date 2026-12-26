export interface Provider {
  baseUrl: string;
  model: string;
  apiKey: string;
}

export interface ScanResult {
  pages: Array<{ preview: string; transcription: string }>;
  recipe: {
    title: { value: string };
    ingredientGroups: Array<{ name: string | null; ingredients: Array<{ sourceText: string }> }>;
    instructions: Array<{ sourceText: string }>;
    notes: string[];
    warnings: string[];
  };
}

export interface ScanDraft {
  title: string;
  slug: string;
  ingredientGroups: Array<{ name: string | null; ingredients: string[] }>;
  instructions: string[];
  notes: string[];
}

export const maxScanBytes = 16 * 1024 * 1024;
export const scanExtensions = ['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.pdf'];

export function scanExtension(file: File): string {
  const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  if (!scanExtensions.includes(extension)) throw new Error('Choose a JPEG, PNG, TIFF or PDF.');
  if (!file.size || file.size > maxScanBytes) throw new Error('Choose a non-empty file up to 16 MiB.');
  return extension;
}

/** Keep the original file name out of the request. The pipeline checks the file signature. */
export function encodeScan(file: File, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const reader = new FileReader();
    const cancel = () => reader.abort();
    signal.addEventListener('abort', cancel, { once: true });
    reader.onloadend = () => {
      signal.removeEventListener('abort', cancel);
      if (signal.aborted) reject(signal.reason);
      else if (typeof reader.result !== 'string') reject(new Error('Could not read this file.'));
      else resolve(reader.result.slice(reader.result.indexOf(',') + 1));
    };
    reader.readAsDataURL(file);
  });
}
