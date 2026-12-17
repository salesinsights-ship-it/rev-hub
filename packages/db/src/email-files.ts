import { invalid } from './access';

export type EmailFile = { filename: string; contentType: string; base64: string };

export function emailFiles(input: unknown): EmailFile[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 5) throw invalid('Attach up to five files');
  let size = 0;
  return input.map(item => {
    const { filename, base64 } = item ?? {};
    if (typeof filename !== 'string' || filename.length > 150 || /[\/\\\p{Cc}\p{Cf}]/u.test(filename) ||
        typeof base64 !== 'string' || !base64.length || base64.length > 2796204)
      throw invalid('Invalid attachment or file too large');
    const bytes = Buffer.from(base64, 'base64');
    size += bytes.length;
    if (size > 2 * 1024 * 1024) throw invalid('Attachments must total 2 MB or less');
    if (bytes.toString('base64') !== base64) throw invalid('Invalid attachment data');
    const contentType = /\.pdf$/i.test(filename) && bytes.subarray(0, 5).toString() === '%PDF-' ? 'application/pdf'
      : /\.png$/i.test(filename) && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'image/png'
      : /\.jpe?g$/i.test(filename) && bytes.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg' : '';
    if (!contentType) throw invalid('Attach a PDF, PNG or JPEG with the matching file extension');
    return { filename, contentType, base64 };
  });
}
