'use client';

import React, { forwardRef, useLayoutEffect, useRef } from 'react';

// A dd/mm/yyyy box like the old software's masked date box: the slashes stay in place (__/__/____),
// only the digits are typed, and Backspace takes away a digit, never a slash.
// The form gets the date as dd/mm/yyyy (or as far as typed: 01/1), exactly as before.

/** The digits of a date as typed or saved: dd/mm/yyyy, ddmmyyyy, or yyyy-mm-dd (turned round) */
export function dateDigits(value: any): string {
  const text = String(value ?? '').trim();
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}${iso[2]}${iso[1]}`;
  // A saved d/m/yyyy (1/12/2026): day and month made two digits
  const dmy = text.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})$/);
  if (dmy) return `${dmy[1].padStart(2, '0')}${dmy[2].padStart(2, '0')}${dmy[3]}`.slice(0, 8);
  return text.replace(/\D/g, '').slice(0, 8);
}

/** The form's value: the digits with their slashes (01/12/2026), nothing after the last digit */
export function slashDate(digits: string): string {
  const d = digits.slice(0, 8);
  return d.length > 4 ? `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}` : d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
}

/** What the box shows: every slash in place, _ where a digit is still to come */
export function maskedDate(digits: string): string {
  const d = (digits + '________').slice(0, 8);
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4, 8)}`;
}

/** Where the cursor goes: right after the last digit typed (the slashes are stepped over) */
export function caretAfter(count: number): number {
  return count < 2 ? count : count < 4 ? count + 1 : Math.min(count + 2, 10);
}

/** The digits after an edit: a deleted slash (or _) takes the digit before it with it */
export function nextDigits(raw: string, before: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  const shown = before ? maskedDate(before) : '';
  if (digits === before && raw.length < shown.length) return before.slice(0, -1);
  return digits;
}

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  value: string | null | undefined;
  onChange: (e: { target: { value: string } }) => void;
};

const SlashDateInput = forwardRef<HTMLInputElement, Props>(function SlashDateInput({ value, onChange, placeholder, ...rest }, outerRef) {
  const inner = useRef<HTMLInputElement | null>(null);
  const text = String(value ?? '');
  const digits = dateDigits(text);
  // A box holding something that is not a date (---) shows it as it is
  const shown = digits ? maskedDate(digits) : (text && !/\d/.test(text) ? text : '');
  const wantCaret = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = inner.current;
    if (el && wantCaret.current !== null && document.activeElement === el) {
      el.setSelectionRange(wantCaret.current, wantCaret.current);
      wantCaret.current = null;
    }
  });

  return (
    <input
      {...rest}
      ref={el => {
        inner.current = el;
        if (typeof outerRef === 'function') outerRef(el);
        else if (outerRef) outerRef.current = el;
      }}
      type="text"
      inputMode="numeric"
      value={shown}
      placeholder={placeholder === '//' || !placeholder ? '__/__/____' : placeholder}
      onChange={e => {
        const next = nextDigits(e.target.value, digits);
        wantCaret.current = caretAfter(next.length);
        onChange({ target: { value: slashDate(next) } });
      }}
      onBlur={e => {
        rest.onBlur?.(e);
        // A short year (01/12/26) becomes 2026 on leaving the box; set after the form's own blur, so it stays
        if (digits.length === 6) onChange({ target: { value: slashDate(`${digits.slice(0, 4)}20${digits.slice(4)}`) } });
      }}
      onFocus={e => {
        // Into the box (Tab): the whole date selected, so typing a new one replaces it
        const el = e.currentTarget;
        requestAnimationFrame(() => { try { if (document.activeElement === el && el.selectionStart === el.selectionEnd) el.select(); } catch { /* not focusable now */ } });
        rest.onFocus?.(e);
      }}
    />
  );
});

export default SlashDateInput;
