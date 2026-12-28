export function pdfAssets(brandSvg: string, languages?: readonly string[]): Promise<{
  fonts: string[]; scripts: Record<string, string>; wordmark: string;
}>;
export function pdfAssetSource(brandSvg: string, languages?: readonly string[]): Promise<string>;
export function buildPdfAssets(brandSvg: string, target: string, languages?: readonly string[]): Promise<void>;
