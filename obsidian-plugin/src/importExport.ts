import { parseSetupDocument, type SetupDocument } from './model';

export interface ImportReport {
  imported: number;
  skipped: { label: string; reason: string }[];
  pomodoroApplied: boolean;
}

export function processSetupJson(
  jsonText: string,
): { ok: true; doc: SetupDocument; report: ImportReport } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return { ok: false, error: `Invalid JSON syntax: ${(err as Error).message}` };
  }

  const result = parseSetupDocument(parsed);
  if (!result.ok) {
    return { ok: false, error: result.error };
  }

  return {
    ok: true,
    doc: result.value,
    report: {
      imported: result.value.alarms.length,
      skipped: result.warnings,
      pomodoroApplied: true,
    },
  };
}

export async function pickAndReadJsonFile(): Promise<string | null> {
  const { promise, resolve } = Promise.withResolvers<string | null>();
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';

  input.onchange = () => {
    const file = input.files?.[0];
    if (!file) {
      resolve(null);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : null);
    };
    reader.onerror = () => {
      resolve(null);
    };
    reader.readAsText(file);
  };

  input.oncancel = () => {
    resolve(null);
  };

  input.click();
  return promise;
}

export function triggerDownload(content: string, filename: string = 'tempo-setup.json'): void {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function exportSetupToFile(doc: SetupDocument): Promise<void> {
  const json = JSON.stringify(doc, null, 2);
  triggerDownload(json, 'tempo-setup.json');
}
