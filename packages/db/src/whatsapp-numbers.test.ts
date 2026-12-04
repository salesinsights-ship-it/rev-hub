import { describe, expect, it } from 'vitest';
import { pickWhatsAppNumber, planWhatsAppSend, toE164, waKind, waMeLink } from './whatsapp-numbers';

describe('toE164', () => {
  it.each([
    ['9876543210', '+919876543210'],
    ['09876543210', '+919876543210'],
    ['919876543210', '+919876543210'],
    ['+91 98765 43210', '+919876543210'],
    ['+91-98765-43210', '+919876543210'],
    ['(+91) 98765.43210', '+919876543210'],
    ['0091 98765 43210', '+919876543210'],
    ['+91 0 98765 43210', '+919876543210'],
    ['9109876543210', '+919876543210'],
    ['011-2345-6789', '+911123456789'],
    ['+971 50 123 4567', '+971501234567'],
    ['9876543210 ext 12', '+919876543210'],
  ])('%s -> %s', (raw, want) => expect(toE164(raw)).toBe(want));

  it.each(['', '   ', null, undefined, '23456789', '98765', 'call office', '+0123456789', '98765432101234567'])('%s cannot be read', (raw) => {
    expect(toE164(raw as string)).toBeNull();
  });
});

describe('waKind', () => {
  it('Indian mobiles start 6-9; other Indian numbers are landlines', () => {
    expect(waKind('+919876543210')).toBe('ok');
    expect(waKind('+916000000000')).toBe('ok');
    expect(waKind('+911123456789')).toBe('landline');
    expect(waKind('+914422334455')).toBe('landline');
    expect(waKind('+971501234567')).toBe('ok');
  });
});

describe('pickWhatsAppNumber', () => {
  it('prefers the mobile, falls back to the phone when the mobile is a landline', () => {
    expect(pickWhatsAppNumber({ mobile: '+919876543210', phone: '+919999999999' })).toEqual({ ok: true, number: '+919876543210', from: 'mobile' });
    expect(pickWhatsAppNumber({ mobile: '+911123456789', phone: '9999999999' })).toEqual({ ok: true, number: '+919999999999', from: 'phone' });
  });
  it('gives a reason when nothing can be messaged', () => {
    expect(pickWhatsAppNumber({})).toEqual({ ok: false, reason: 'no_number' });
    expect(pickWhatsAppNumber({ mobile: '+911123456789' })).toEqual({ ok: false, reason: 'landline' });
    expect(pickWhatsAppNumber({ mobile: 'n/a' })).toEqual({ ok: false, reason: 'invalid_number' });
    expect(pickWhatsAppNumber({ mobile: 'n/a', phone: '+911123456789' })).toEqual({ ok: false, reason: 'landline' });
    expect(pickWhatsAppNumber({ mobile: '+919876543210', whatsappConsent: 'opted_out' })).toEqual({ ok: false, reason: 'opted_out' });
  });
});

describe('planWhatsAppSend', () => {
  it('sends once per number and accounts for every contact', () => {
    const list = [
      { id: 'a', mobile: '+919876543210' },
      { id: 'b', mobile: '09876543210' }, // same school office mobile as a
      { id: 'c', phone: '+911123456789' },
      { id: 'd' },
      { id: 'e', mobile: '+919000000001', whatsappConsent: 'opted_out' },
      { id: 'f', mobile: '+919000000002' },
    ];
    const plan = planWhatsAppSend(list);
    expect(plan.sendCount).toBe(2);
    expect(plan.skipped).toEqual({ no_number: 1, landline: 1, invalid_number: 0, same_number: 1, opted_out: 1, not_on_whatsapp: 0 });
    expect(plan.rows).toHaveLength(list.length);
    expect(plan.rows[0]).toMatchObject({ number: '+919876543210', reason: null, sharedWith: 1 });
    expect(plan.rows[1]).toMatchObject({ number: '+919876543210', reason: 'same_number' });
    const sent = plan.rows.filter((r) => !r.reason).length;
    const skipped = Object.values(plan.skipped).reduce((a, b) => a + b, 0);
    expect(sent + skipped).toBe(list.length);
  });

  it('leaves out blocked numbers', () => {
    const plan = planWhatsAppSend([{ mobile: '+919876543210' }, { mobile: '+919000000002' }], new Map([['+919876543210', 'not_on_whatsapp' as const]]));
    expect(plan.sendCount).toBe(1);
    expect(plan.skipped.not_on_whatsapp).toBe(1);
  });
});

describe('waMeLink', () => {
  it('builds a click-to-chat link with the text typed in', () => {
    expect(waMeLink('+919876543210', 'Hello Sir/Madam & team')).toBe('https://wa.me/919876543210?text=Hello%20Sir%2FMadam%20%26%20team');
  });
});
