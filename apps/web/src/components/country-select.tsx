'use client';

import React, { useMemo } from 'react';
import { COUNTRY_CODES, countryName } from '@leadmate/shared';

/** The countries we email most, first; then all others by name. */
const FIRST = ['BD', 'DE', 'GB', 'FR', 'IT', 'ES', 'NL', 'AT', 'CH', 'BE'];

export function CountrySelect(props: {
  id: string;
  value: string;
  onChange: (code: string) => void;
  emptyLabel: string;
  className?: string;
  required?: boolean;
}) {
  const others = useMemo(
    () =>
      COUNTRY_CODES.filter((c) => !FIRST.includes(c))
        .map((code) => ({ code, name: countryName(code) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    []
  );
  const unknown = props.value && !COUNTRY_CODES.includes(props.value);
  return (
    <select id={props.id} value={props.value} onChange={(e) => props.onChange(e.target.value)} required={props.required} className={props.className}>
      <option value="">{props.emptyLabel}</option>
      {unknown && <option value={props.value}>{props.value}</option>}
      {FIRST.map((code) => (
        <option key={code} value={code}>
          {countryName(code)}
        </option>
      ))}
      <option disabled>──────────</option>
      {others.map((c) => (
        <option key={c.code} value={c.code}>
          {c.name}
        </option>
      ))}
    </select>
  );
}
