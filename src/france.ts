import { translationLanguage } from "./format.js";
import { categoryLabel, deliveryAddressLabel, deliveryDateLabel, itemDateLabel } from "./locales/categories.js";
import { terms } from "./locales/terms.js";
import { operationKind, type FiscalDocument, type FiscalCustomer, type TranslationLanguage } from "./model.js";

const maxFieldLength = 240;
const individualForms = ["ei", "entrepreneur individuel"];

function siren(party: FiscalCustomer) {
  return typeof party.registration === "string" && /^\d{9}$/.test(party.registration) &&
    (party.vatId === null || (typeof party.vatId === "string" && /^FR[0-9A-Z]{2}\d{9}$/.test(party.vatId) &&
      party.vatId.endsWith(party.registration)));
}

function validText(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxFieldLength;
}

function normalized(value: string) {
  return value.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("fr");
}

function billingDetails(doc: FiscalDocument) {
  const { france, seller, customer } = doc;
  const domestic = customer.country === "FR";
  if (seller.country !== "FR" || !siren(seller) || (!seller.vatId && !["franchise", "exempt"].includes(doc.taxReason)) ||
      (!domestic && doc.taxReason === "standard"))
    throw new Error("Unsupported French VAT treatment or identity");
  if (!france || !validText(france.legalForm) || !validText(france.earlyPaymentDiscount) ||
      typeof france.vatOnDebits !== "boolean" ||
      !Number.isSafeInteger(france.dueAt) || france.dueAt <= 0 ||
      !["business", "individual"].includes(france.customerType) ||
      [france.customerBillingAddress, france.sellerBillingAddress, france.deliveryAddress, france.purchaseOrder, france.registryCity]
        .some((value) => value !== undefined && !validText(value)))
    throw new Error("Incomplete French invoice terms");

  const { enterpriseType = "company", shareCapitalCents } = france;
  const individual = enterpriseType === "individual";
  const individualForm = individualForms.includes(normalized(france.legalForm));
  if (individual) {
    if (!individualForm || shareCapitalCents !== undefined) throw new Error("Invalid French individual seller details");
  } else if (enterpriseType !== "company" || individualForm || !france.registryCity ||
      shareCapitalCents === undefined || !Number.isSafeInteger(shareCapitalCents) || shareCapitalCents <= 0)
    throw new Error("Invalid French company details");

  const business = france.customerType === "business";
  const kind = operationKind(doc.lines);
  if ((france.customerSiren !== undefined && (!domestic || !business || france.customerSiren !== customer.registration)) ||
      (!doc.original && france.deliveryAddress && kind === "services") ||
      (france.serviceAt !== undefined && (!Number.isSafeInteger(france.serviceAt) || france.serviceAt <= 0)))
    throw new Error("Invalid French billing details");
  if (business ? ((domestic && !siren(customer)) || !validText(france.latePaymentRate)) :
      (customer.vatId || customer.registration || doc.taxReason === "reverse_charge"))
    throw new Error("Inconsistent French customer details");
  return { france, kind, individual };
}

export function frenchMentions(doc: FiscalDocument) {
  const { france, kind, individual } = billingDetails(doc);
  const language = translationLanguage(doc.format?.language ?? "fr");
  const translated = language ? terms[language] : null;
  const bilingual = (text: (locale: TranslationLanguage) => string) => {
    const french = text("fr");
    const other = language && text(language);
    return other && other !== french ? french + " / " + other : french;
  };
  const label = (key: keyof typeof terms.fr) => bilingual((locale) => terms[locale][key]);
  const capital = france.shareCapitalCents && (france.shareCapitalCents / 100).toLocaleString("fr-FR", {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).replace(/[\u00a0\u202f]/g, " ");
  const registration = france.registryCity && france.registryCity + " " + doc.seller.registration;
  const forms = individual ? individualForms : [normalized(france.legalForm)];
  const name = normalized(doc.seller.name);
  const hasForm = forms.some((form) => name.startsWith(form + " ") || name.endsWith(" " + form));
  const identity = [hasForm ? doc.seller.name : doc.seller.name + " " + france.legalForm];
  if (capital) identity.push(terms.fr.capital + " " + capital + " EUR");
  identity.push(registration ? terms.fr.registry + " " + registration : "SIREN " + doc.seller.registration);
  const lines = [identity.join(" · ")];
  if (translated) {
    const details = [translated.legalForm + " " + france.legalForm];
    if (capital) details.push(translated.capital + " " + capital + " EUR");
    if (registration) details.push(translated.registry + " " + registration);
    lines.push(details.join(" / "));
  }
  lines.push(bilingual((locale) => categoryLabel(locale, kind)));
  if (france.vatOnDebits && kind !== "goods" && doc.taxReason === "standard") lines.push(label("debits"));
  if (france.sellerBillingAddress) lines.push(label("sellerAddress") + " " + france.sellerBillingAddress);
  if (france.customerBillingAddress) lines.push(label("customerAddress") + " " + france.customerBillingAddress);
  const billingAddress = france.customerBillingAddress ?? doc.customer.address;
  if (!billingAddress) throw new Error("Invalid French billing details");
  if (kind !== "services" && france.deliveryAddress && normalized(france.deliveryAddress) !== normalized(billingAddress))
    lines.push(bilingual(deliveryAddressLabel) + " " + france.deliveryAddress);
  if (france.purchaseOrder) lines.push(label("order") + " " + france.purchaseOrder);
  if (doc.original) return lines;

  const calendar = new Intl.DateTimeFormat(doc.format?.dateFormat === "iso" ? "sv-SE" : "fr-FR", {
    year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/Paris",
  });
  const separator = translated ? " " : " · ";
  if (france.serviceAt) {
    const dateLabel = kind === "services" ? label("serviceDate") :
      bilingual(kind === "goods" ? deliveryDateLabel : itemDateLabel);
    lines.push(dateLabel + " " + calendar.format(france.serviceAt * 1000));
  }
  lines.push(
    label("dueDate") + " " + calendar.format(france.dueAt * 1000),
    label("discount") + separator + france.earlyPaymentDiscount,
  );
  if (france.customerType === "business") lines.push(
    label("lateRate") + separator + france.latePaymentRate,
    label("recovery") + separator + "40 EUR",
  );
  return lines;
}
