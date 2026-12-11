import fs from 'node:fs/promises';
import path from 'node:path';

/** JetBrains Mono for server-rendered images (Satori reads woff, not woff2). Files are traced into each image route. */
const dir = path.join(process.cwd(), 'node_modules', '@fontsource', 'jetbrains-mono', 'files');
type Font = { name: string; data: Buffer; weight: 400 | 700 | 800; style: 'normal' };
let cache: Promise<Font[]> | null = null;

export function loadFonts(): Promise<Font[]> {
  return (cache ??= Promise.all(
    ([400, 700, 800] as const).map(async (weight) => ({ name: 'JetBrains Mono', data: await fs.readFile(path.join(dir, `jetbrains-mono-latin-${weight}-normal.woff`)), weight, style: 'normal' as const }))
  ));
}

export const BRAND = { counter: '#E9E6DF', paper: '#FFFEFA', ink: '#1B1B19', muted: '#5C5A55', red: '#B3261E', printer: '#2A2927' };
