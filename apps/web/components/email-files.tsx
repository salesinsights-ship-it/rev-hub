'use client';
import { ApiError } from '@/lib/client';
import type { EmailTemplate } from '@/lib/email';

export function storedFiles(t: EmailTemplate) {
  return (t.attachments ?? []).map(file => new File([Uint8Array.from(atob(file.base64), c => c.charCodeAt(0))],
    file.filename, { type: file.contentType }));
}

export function encodeFiles(files: File[]) {
  return Promise.all(files.map(file => new Promise<{ filename: string; base64: string }>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ filename: file.name, base64: String(reader.result).split(',')[1]! });
    reader.onerror = () => reject(new ApiError(400, 'Could not read the selected file. Choose it again.'));
    reader.readAsDataURL(file);
  })));
}

export function EmailFiles({ files, setFiles, busy, readOnly, fileError, setFileError }: {
  files: File[]; setFiles: (next: File[]) => void; busy: boolean; readOnly?: boolean;
  fileError: string; setFileError: (message: string) => void;
}) {
  return (
    <div className="rh-files">
      {!readOnly && <label className="rh-picker">
        <strong>＋ Attach files</strong>
        <span>PDF, PNG or JPG · Up to 5 files, 2 MB combined</span>
        <input type="file" multiple disabled={busy} accept=".pdf,.jpg,.jpeg,.png" onChange={e => {
          const next = [...files, ...Array.from(e.target.files ?? [])];
          e.target.value = '';
          if (next.length > 5 || next.reduce((n, f) => n + f.size, 0) > 2097152 || next.some(f => !f.size || !/\.(pdf|png|jpe?g)$/i.test(f.name))) {
            setFileError('Choose up to 5 non-empty PDFs, PNGs or JPEGs, 2 MB total. Files were not added.');
            return;
          }
          setFileError(''); setFiles(next);
        }} />
      </label>}
      {fileError && <div role="alert">{fileError} <button type="button" className="link-btn" onClick={() => setFileError('')}>Dismiss</button></div>}
      {files.map((file, i) => <div className="rh-file" key={i}>
        <strong>{file.name}</strong><span>{Math.ceil(file.size / 1024)} KB</span>
        {!readOnly && <button type="button" className="link-btn" disabled={busy} aria-label={`Remove ${file.name}`} onClick={() => { setFiles(files.filter((_, j) => j !== i)); setFileError(''); }}>Remove</button>}
      </div>)}
      {files.length > 0 && <small>All recipients receive the same files.</small>}
    </div>
  );
}
