import { expect, it } from 'vitest';
import { emailFiles } from './email-files';

it('rejects invalid file types, unsafe names and oversized files', () => {
    for (const [filename, base64] of [['file.pdf', 'bm90YXBkZg=='], ['../file.pdf', 'JVBERi0='], ['large.pdf', Buffer.alloc(2097153).toString('base64')]]) {
      expect(() => emailFiles([{ filename, base64 }])).toThrow();
    }
});
