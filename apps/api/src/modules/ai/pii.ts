/**
 * Deterministic PII redaction applied before any text leaves the backend
 * to external LLM or embedding providers (LGPD compliance).
 */

const CPF_FORMATTED_RE = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g;
const CNPJ_FORMATTED_RE = /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g;
const CPF_LABELED_RE = /\b(cpf[:\s#-]*)\d{11}\b/gi;
const CNPJ_LABELED_RE = /\b(cnpj[:\s#-]*)\d{14}\b/gi;
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PIX_UUID_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const CARD_PAN_RE = /\b(?:\d[ -]*?){13,19}\b/g;
const PHONE_BR_RE =
  /(?:\+?55\s?)?(?:\(?\d{2}\)?\s?)(?:9\d{4}|\d{4})[-.\s]?\d{4}\b/g;
const BANK_ACCOUNT_RE =
  /\b(?:ag(?:[eê]ncia)?\.?\s*\d{3,5}(?:-\d)?\s*(?:c\/?c|conta|cp)?\.?\s*\d{4,12}(?:-[\dxX])?|conta\s*\d{4,12}-[\dxX])\b/gi;

/**
 * Redacts Brazilian PII (CPF, CNPJ, e-mail, phone, card PAN, PIX UUID keys,
 * and bank agency/account numbers) while preserving monetary amounts and dates.
 */
export function redactPii(input: string): string {
  if (!input) {
    return input;
  }

  return input
    .replace(CNPJ_FORMATTED_RE, '[CNPJ]')
    .replace(CPF_FORMATTED_RE, '[CPF]')
    .replace(CNPJ_LABELED_RE, '$1[CNPJ]')
    .replace(CPF_LABELED_RE, '$1[CPF]')
    .replace(EMAIL_RE, '[EMAIL]')
    .replace(PIX_UUID_RE, '[PIX_KEY]')
    .replace(BANK_ACCOUNT_RE, '[BANK_ACCOUNT]')
    .replace(CARD_PAN_RE, (match) => {
      const digitsOnly = match.replace(/\D/g, '');
      if (digitsOnly.length >= 13 && digitsOnly.length <= 19) {
        return '[CARD_REDACTED]';
      }
      return match;
    })
    .replace(PHONE_BR_RE, '[PHONE]');
}
