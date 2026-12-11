import { publicUrl } from '../../../kernel/net/public-url.js';

export const maxManualUrlLength = 4000;

/** Syntactic validation only. DNS and redirects are checked by the worker's PublicWeb transport. */
export function canonicalManualUrl(input: string): string {
  if (input.length > maxManualUrlLength || !/^https?:\/\/[^/?#]+/i.test(input) ||
      /[\s\p{Cc}\p{Cs}\\]/u.test(input) || /%(?![0-9a-f]{2})/i.test(input)) throw new Error('Invalid public URL');
  const url = publicUrl(input);
  url.hostname = url.hostname.replace(/\.$/, '');
  const canonical = url.href;
  if (canonical.length > maxManualUrlLength) throw new Error('Invalid public URL');
  return canonical;
}
