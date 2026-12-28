import type { DocumentLanguage, TranslationLanguage } from "../model.js";

type Line = "service" | "proration" | "credit";
type Terms = Record<Line | "refund" | "reduction", string>;

const terms: Record<TranslationLanguage | "bg", Terms> = {
  bg: {
    service: "Абонамент", proration: "Преизчисление", credit: "Намаление на абонамент",
    refund: "Намаление на цената на абонамента", reduction: "Намаление на цената на абонамента",
  },
  fr: {
    service: "Abonnement", proration: "Prorata d’abonnement", credit: "Avoir sur l’abonnement",
    refund: "Remboursement de l’abonnement", reduction: "Réduction du prix de l’abonnement",
  },
  en: {
    service: "Subscription", proration: "Subscription proration", credit: "{name} subscription adjustment",
    refund: "Subscription refund", reduction: "Subscription price reduction",
  },
  de: {
    service: "Abonnement", proration: "Anteiliger Abopreis", credit: "Gutschrift für das {name}-Abo",
    refund: "Erstattung des Abopreises", reduction: "Minderung des Abopreises",
  },
  es: {
    service: "Suscripción a", proration: "Prorrateo de", credit: "Abono de la suscripción a",
    refund: "Reembolso de la suscripción", reduction: "Reducción del precio de la suscripción",
  },
  it: {
    service: "Abbonamento a", proration: "Ricalcolo di", credit: "Rettifica dell’abbonamento a",
    refund: "Rimborso dell’abbonamento", reduction: "Riduzione del prezzo dell’abbonamento",
  },
  nl: {
    service: "Abonnement", proration: "Abonnement naar rato", credit: "Correctie van het {name}-abonnement",
    refund: "Terugbetaling van abonnementskosten", reduction: "Verlaging van de abonnementsprijs",
  },
  pt: {
    service: "Subscrição de", proration: "Acerto proporcional de", credit: "Crédito da subscrição de",
    refund: "Reembolso da subscrição", reduction: "Redução do preço da subscrição",
  },
  ru: {
    service: "Подписка", proration: "Перерасчёт подписки", credit: "Корректировка стоимости подписки",
    refund: "Возврат оплаты за подписку", reduction: "Снижение стоимости подписки",
  },
  pl: {
    service: "Abonament", proration: "Proporcjonalna opłata za abonament", credit: "Korekta opłaty za abonament",
    refund: "Zwrot opłaty za abonament", reduction: "Obniżenie ceny abonamentu",
  },
  tr: {
    service: "{name} aboneliği", proration: "{name} kıst abonelik ücreti", credit: "{name} abonelik ücreti düzeltmesi",
    refund: "Abonelik ücreti iadesi", reduction: "Abonelik ücreti indirimi",
  },
  ro: {
    service: "Abonament", proration: "Recalculare proporțională a abonamentului", credit: "Corecție pentru abonamentul",
    refund: "Rambursarea abonamentului", reduction: "Reducerea prețului abonamentului",
  },
  uk: {
    service: "Підписка", proration: "Перерахунок плати за підписку", credit: "Коригування плати за підписку",
    refund: "Повернення коштів за підписку", reduction: "Зменшення вартості підписки",
  },
  vi: {
    service: "Gói thuê bao", proration: "Cước thuê bao theo tỷ lệ", credit: "Điều chỉnh cước thuê bao",
    refund: "Hoàn tiền thuê bao", reduction: "Giảm cước thuê bao",
  },
  id: {
    service: "Langganan", proration: "Biaya langganan prorata", credit: "Penyesuaian biaya langganan",
    refund: "Pengembalian biaya langganan", reduction: "Pengurangan biaya langganan",
  },
  ar: {
    service: "اشتراك", proration: "رسوم الاشتراك حسب المدة", credit: "تعديل رسوم الاشتراك",
    refund: "رد رسوم الاشتراك", reduction: "تخفيض رسوم الاشتراك",
  },
  hi: {
    service: "{name} की सदस्यता", proration: "{name} का आनुपातिक सदस्यता शुल्क", credit: "{name} के सदस्यता शुल्क का समायोजन",
    refund: "सदस्यता शुल्क की वापसी", reduction: "सदस्यता शुल्क में कटौती",
  },
  ja: {
    service: "{name} 定期利用料", proration: "{name} 日割り利用料", credit: "{name} 定期利用料の調整",
    refund: "定期利用料の返金", reduction: "定期利用料の減額",
  },
  ko: {
    service: "{name} 구독료", proration: "{name} 구독료 일할 계산", credit: "{name} 구독료 조정",
    refund: "구독료 환불", reduction: "구독료 인하",
  },
  zh: {
    service: "{name} 订阅费", proration: "{name} 按比例计算的订阅费", credit: "{name} 订阅费调整",
    refund: "订阅费退款", reduction: "订阅费减免",
  },
  bn: {
    service: "{name} সাবস্ক্রিপশন", proration: "{name} আনুপাতিক সাবস্ক্রিপশন ফি", credit: "{name} সাবস্ক্রিপশন ফি সমন্বয়",
    refund: "সাবস্ক্রিপশন ফি ফেরত", reduction: "সাবস্ক্রিপশন ফি হ্রাস",
  },
};

function bilingual(language: DocumentLanguage, key: keyof Terms) {
  if (language === "fr") return terms.fr[key];
  const primary = language.startsWith("bg-") ? terms.bg : terms.fr;
  const secondary = terms[language.slice(3) as TranslationLanguage];
  return primary[key] + " / " + secondary[key];
}

export function serviceDescription(language: DocumentLanguage, key: Line, name: string) {
  if (language === "bg-en" && key !== "credit") return terms.bg[key] + " / " + name;
  const label = bilingual(language, key);
  return label.includes("{name}") ? label.replace("{name}", () => name) : label + " " + name;
}

export function creditReason(language: DocumentLanguage, refund: boolean) {
  return bilingual(language, refund ? "refund" : "reduction");
}
