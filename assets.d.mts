export function scriptFont(code: string): Promise<string | undefined>;
export function pdfAssets(logo: string | Uint8Array, languages?: readonly string[]): Promise<{
  fonts: string[]; scripts: Record<string, string>; wordmark: string;
}>;
export function pdfAssetSource(logo: string | Uint8Array, languages?: readonly string[]): Promise<string>;
export function buildPdfAssets(logo: string | Uint8Array, target: string, languages?: readonly string[]): Promise<void>;
