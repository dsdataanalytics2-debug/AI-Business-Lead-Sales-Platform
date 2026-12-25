/** Countries by ISO 3166-1 alpha-2 code, so people pick a name and never type a code. */
export const COUNTRY_CODES: readonly string[] = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ ' +
  'NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
  'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');

const KNOWN = new Set(COUNTRY_CODES);

/** Languages a country column is likely to be written in. */
const NAME_LOCALES = ['en', 'de', 'fr', 'es', 'it', 'nl', 'bn'];

const EXTRA_NAMES: Record<string, string> = {
  uk: 'GB',
  'great britain': 'GB',
  england: 'GB',
  scotland: 'GB',
  wales: 'GB',
  usa: 'US',
  'u.s.a.': 'US',
  'united states of america': 'US',
  uae: 'AE',
  holland: 'NL',
  turkey: 'TR',
  'czech republic': 'CZ'
};

const nameKey = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');

export function countryName(code: string, locale = 'en'): string {
  const upper = code.trim().toUpperCase();
  if (!KNOWN.has(upper)) return code;
  try {
    return new Intl.DisplayNames([locale], { type: 'region' }).of(upper) ?? upper;
  } catch {
    return upper;
  }
}

let codesByName: Map<string, string> | null = null;

function nameIndex(): Map<string, string> {
  if (codesByName) return codesByName;
  const index = new Map<string, string>();
  for (const locale of NAME_LOCALES) {
    for (const code of COUNTRY_CODES) {
      const key = nameKey(countryName(code, locale));
      if (!index.has(key)) index.set(key, code);
    }
  }
  for (const [name, code] of Object.entries(EXTRA_NAMES)) index.set(name, code);
  codesByName = index;
  return index;
}

/** "de", "Germany", "Deutschland" or "UK" → ISO code; null when it is not a country we know. */
export function toCountryCode(value: string | null | undefined): string | null {
  const text = value?.trim() ?? '';
  if (!text) return null;
  const upper = text.toUpperCase();
  if (KNOWN.has(upper)) return upper;
  return nameIndex().get(nameKey(text)) ?? null;
}
