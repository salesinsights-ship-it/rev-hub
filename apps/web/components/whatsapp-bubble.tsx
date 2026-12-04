// A WhatsApp message as the contact will see it: a chat bubble, with *bold*, _italics_ and ~strikethrough~ shown
// the way WhatsApp shows them.
import { Fragment, type ReactNode } from 'react';
import './whatsapp.css';

function format(line: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g;
  let last = 0;
  for (const m of line.matchAll(re)) {
    if (m.index! > last) out.push(line.slice(last, m.index));
    const inner = m[0].slice(1, -1);
    out.push(m[0][0] === '*' ? <strong key={m.index}>{inner}</strong> : m[0][0] === '_' ? <em key={m.index}>{inner}</em> : <s key={m.index}>{inner}</s>);
    last = m.index! + m[0].length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

export function WhatsAppBubble({ text, to, from }: { text: string; to?: string | null; from?: string | null }) {
  return (
    <div className="wa-chat" aria-label="WhatsApp preview">
      {(to || from) && <div className="wa-chat-head">{to ? `To ${to}` : ''}{to && from ? ' · ' : ''}{from ? `from ${from}` : ''}</div>}
      <div className="wa-chat-body">
        {text ? (
          <div className="wa-bubble">
            {text.split('\n').map((l, i, all) => <Fragment key={i}>{format(l)}{i < all.length - 1 && <br />}</Fragment>)}
          </div>
        ) : <p className="muted wa-empty">Choose a template to see the message</p>}
      </div>
    </div>
  );
}
