// A fixed series per ledger. The prefix alphabet and length are library choices, not French statutory limits.
const prefixPattern = /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/;

export function isInvoiceNumber(country, value) {
  if (typeof value !== "string" || value.length > 27) return false;
  if (country === "BG") return /^\d{10}$/.test(value) && Number(value) > 0;
  if (country !== "FR") return false;
  const separator = value.lastIndexOf("-");
  const prefix = value.slice(0, separator);
  const counter = value.slice(separator + 1);
  return (separator < 0 || (prefix.length <= 16 && prefixPattern.test(prefix))) &&
    /^\d{1,10}$/.test(counter) && Number(counter) > 0;
}

export function invoiceSeries(country, firstNumber, numbering = {}) {
  const { prefix = "", minDigits = country === "BG" ? 10 : 1 } = numbering;
  if (!Number.isSafeInteger(firstNumber) || firstNumber < 1 || firstNumber > 9999999999 ||
      (country !== "FR" && country !== "BG") || !Number.isInteger(minDigits) || minDigits < 1 || minDigits > 10 ||
      typeof prefix !== "string" || prefix.length > 16 || (prefix && !prefixPattern.test(prefix)) ||
      (country === "BG" && (prefix || minDigits !== 10)))
    throw new Error("Invalid fiscal series");
  const lastNumber = country === "BG" ? (Math.floor(firstNumber / 1e9) + 1) * 1e9 - 1 : 9999999999;
  const lead = prefix ? prefix + "-" : "";
  function format(position) {
    if (!Number.isSafeInteger(position) || position < firstNumber || position > lastNumber)
      throw new Error("Position outside fiscal series");
    return lead + String(position).padStart(minDigits, "0");
  }
  function parse(value) {
    if (!isInvoiceNumber(country, value) || !value.startsWith(lead)) return null;
    const position = Number(value.slice(lead.length));
    return Number.isSafeInteger(position) && position >= firstNumber && position <= lastNumber &&
      format(position) === value ? position : null;
  }
  return { lastNumber, lead, minDigits, format, parse };
}
