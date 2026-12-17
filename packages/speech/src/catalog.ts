// The speech models Bungee can download. Each file is pinned to one revision
// and one SHA-256, so what runs is exactly what was measured (ADR 0003).

export interface SpeechModelFile {
  name: string;
  bytes: number;
  sha256: string;
}

export interface SpeechModel {
  id: string;
  /** Shown in Settings. */
  label: string;
  /** The weights' licence, and the credit the licence asks for. */
  licence: string;
  credit: string;
  /** Where a person can read about the model. */
  page: string;
  /** Hugging Face repository and the exact revision the files come from. */
  repo: string;
  revision: string;
  kind: 'nemo-transducer';
  files: SpeechModelFile[];
}

export const PARAKEET_TDT_V2: SpeechModel = {
  id: 'parakeet-tdt-0.6b-v2-int8',
  label: 'NVIDIA Parakeet TDT 0.6B v2 (English)',
  licence: 'CC BY 4.0',
  credit: 'Parakeet TDT 0.6B v2 by NVIDIA, licensed CC BY 4.0; ONNX export by the sherpa-onnx project (Apache-2.0). NVIDIA does not endorse Bungee.',
  page: 'https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2',
  repo: 'csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8',
  revision: '84b478d541cdbf0c296a7ab5f1e20a6f8f998114',
  kind: 'nemo-transducer',
  files: [
    { name: 'encoder.int8.onnx', bytes: 652_282_309, sha256: '92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b' },
    { name: 'decoder.int8.onnx', bytes: 7_257_753, sha256: '4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41' },
    { name: 'joiner.int8.onnx', bytes: 1_739_080, sha256: '77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428' },
    { name: 'tokens.txt', bytes: 9_384, sha256: 'ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d' },
  ],
};

export const SPEECH_MODELS: readonly SpeechModel[] = [PARAKEET_TDT_V2];
export const DEFAULT_SPEECH_MODEL = PARAKEET_TDT_V2;

export function speechModel(id: string): SpeechModel | undefined {
  return SPEECH_MODELS.find((m) => m.id === id);
}

export function fileUrl(m: SpeechModel, f: SpeechModelFile): string {
  return `https://huggingface.co/${m.repo}/resolve/${m.revision}/${encodeURIComponent(f.name)}`;
}

export function totalBytes(m: SpeechModel): number {
  return m.files.reduce((n, f) => n + f.bytes, 0);
}
