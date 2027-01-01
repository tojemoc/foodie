import * as ImageManipulator from 'expo-image-manipulator';
import { NativeModules } from 'react-native';
import { bestExpiryDate, extractDates, type DateExtractionResult } from './dateExtraction';

export interface OcrResult {
  text: string;
  dates: DateExtractionResult[];
  bestDate?: string;
  /** unlinked = native module absent · ocr-error = module present but threw ·
   *  on-device = ran · none = produced no text · text-only = manual paste path */
  engine: 'unlinked' | 'ocr-error' | 'on-device' | 'none' | 'text-only';
}

type Recognizer = (uri: string) => Promise<string>;

/**
 * On-device text recognition adapter.
 * Prefers ML Kit when the native module is present in a prebuilt native app.
 * Falls back so the UI can accept pasted label text / manual entry —
 * never calls a cloud LLM for date OCR.
 */
export async function recognizeTextFromImageUri(uri: string): Promise<OcrResult> {
  const prepared = await ImageManipulator.manipulateAsync(
    uri,
    // Keep substantially more label detail than the old 1280px pass. Small
    // stamped dates are often the only text the user needs us to recognize.
    [{ resize: { width: 2048 } }],
    { compress: 0.96, format: ImageManipulator.SaveFormat.JPEG },
  );

  const recognize = await resolveRecognizer();
  if (!recognize) {
    return { text: '', dates: [], engine: 'unlinked' };
  }
  let text = '';
  let engine: OcrResult['engine'] = 'on-device';
  try {
    text = await recognize(prepared.uri);
  } catch {
    engine = 'ocr-error';
  }
  const dates = extractDates(text);
  return {
    text,
    dates,
    bestDate: bestExpiryDate(text),
    engine: text ? 'on-device' : engine === 'ocr-error' ? 'ocr-error' : 'none',
  };
}

/** Return the on-device recognizer, or null when the native module isn't linked. */
async function resolveRecognizer(): Promise<Recognizer | null> {
  try {
    // The JS bundle ships even when the native module is absent (e.g. a build
    // where the pod/gradle package wasn't autolinked) — require() succeeds and
    // only the native call fails, so check the native side explicitly.
    if (!NativeModules?.TextRecognition) return null;
    // Static require so Metro can resolve the optional native module.
    // Absent in Expo Go until prebuild + pod install — catch preserves fallback.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mlkit = require('@react-native-ml-kit/text-recognition') as {
      default?: { recognize: (uri: string) => Promise<{ text?: string }> };
      recognize?: (uri: string) => Promise<{ text?: string }>;
    };
    const api = mlkit.default ?? mlkit;
    if (!api?.recognize) return null;
    return async (uri: string) => {
      const result = await api.recognize!(uri);
      return result?.text ?? '';
    };
  } catch {
    return null;
  }
}

/** Pure helper for tests / manual paste of OCR text. */
export function datesFromOcrText(text: string): OcrResult {
  return {
    text,
    dates: extractDates(text),
    bestDate: bestExpiryDate(text),
    engine: 'text-only',
  };
}
