'use client';

import React, { useEffect, useRef, useState } from 'react';

// One date box for the whole app: always typed and shown as dd-mm-yyyy, whatever the computer's language
// setting is, and handed to the form as yyyy-mm-dd (ISO), the same value <input type="date"> gave.
// The 📅 button still opens the computer's calendar to pick a date.

export function isoToDmy(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}

// "05-11-2026", "5/11/2026", "05.11.2026", "05112026", and short ddmmyy "051126" / "05-11-26" -> "2026-11-05";
// anything else (or a date that does not exist) -> null. A two-digit year is 20yy.
export function dmyToIso(text: string): string | null {
  const t = (text || '').trim();
  let d: number, mo: number, y: number;
  const digits = /^(\d{2})(\d{2})(\d{4}|\d{2})$/.exec(t);
  const parts = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/.exec(t);
  if (digits) { d = +digits[1]; mo = +digits[2]; y = +digits[3]; }
  else if (parts) { d = +parts[1]; mo = +parts[2]; y = +parts[3]; }
  else return null;
  if (y < 100) y += 2000;
  if (y < 1900 || y > 2099 || mo < 1 || mo > 12 || d < 1) return null;
  const last = new Date(y, mo, 0).getDate();
  if (d > last) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// Puts the dashes in while typing digits: 0511 -> 05-11, 05112026 -> 05-11-2026
function withDashes(raw: string): string {
  if (/[-/.]/.test(raw)) return raw.slice(0, 10);
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}-${digits.slice(2)}`;
  return `${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4)}`;
}

type Props = {
  value: string;                       // yyyy-mm-dd or ''
  onValue: (iso: string) => void;      // called with yyyy-mm-dd, or '' when the box is emptied
  min?: string;
  max?: string;
  id?: string;
  className?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  title?: string;
};

export default function DateInput({ value, onValue, min, max, id, className, autoFocus, disabled, onKeyDown, title }: Props) {
  const [text, setText] = useState(isoToDmy(value));
  const picker = useRef<HTMLInputElement>(null);

  // The form changed the date itself (reset, picked from the calendar): show it
  useEffect(() => {
    if (dmyToIso(text) !== (value || null) && !(text === '' && !value)) setText(isoToDmy(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const iso = dmyToIso(text);
  const outOfRange = !!iso && ((!!min && iso < min) || (!!max && iso > max));
  const bad = (text !== '' && !iso) || outOfRange;

  const change = (raw: string) => {
    const next = withDashes(raw);
    setText(next);
    if (next === '') { onValue(''); return; }
    const parsed = dmyToIso(next);
    if (parsed) onValue(parsed);
  };

  // A box that should fill its row (w-full / flex-1) keeps doing that; others are sized for dd-mm-yyyy
  const grow = /(^|\s)(w-full|flex-1)(\s|$)/.test(className || '');
  return (
    <span className={`relative inline-flex items-stretch gap-0.5 min-w-0 ${grow ? 'flex-1 w-full' : ''}`}>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        placeholder="ddmmyy"
        value={text}
        autoFocus={autoFocus}
        disabled={disabled}
        title={title || (bad ? (outOfRange ? 'तारीख सीमा से बाहर है' : 'तारीख dd-mm-yyyy में लिखें') : undefined)}
        onChange={e => change(e.target.value)}
        // Leaving the box: a short date is shown in full (22-11-26 -> 22-11-2026); an unfinished or wrong
        // date puts back the date that will really be saved
        onBlur={() => { if (text !== '') setText(isoToDmy(dmyToIso(text) || value)); }}
        onKeyDown={onKeyDown}
        className={`${className || ''} ${grow ? 'flex-1 min-w-0' : 'w-[6.5rem]'} ${bad ? '!border-red-600 !text-red-700' : ''}`}
      />
      <button
        type="button"
        tabIndex={-1}
        disabled={disabled}
        title="कैलेंडर"
        onClick={() => { try { picker.current?.showPicker(); } catch { picker.current?.focus(); } }}
        className="px-1 border border-[#808080] bg-[#F0F0F0] text-xs leading-none disabled:opacity-50"
      >📅</button>
      <input
        ref={picker}
        type="date"
        tabIndex={-1}
        aria-hidden
        value={value || ''}
        min={min}
        max={max}
        onChange={e => { setText(isoToDmy(e.target.value)); onValue(e.target.value); }}
        className="absolute left-0 bottom-0 w-0 h-0 opacity-0 p-0 border-0 pointer-events-none"
      />
    </span>
  );
}
