import type { TranslationLanguage } from "../model.js";
import { terms } from "./terms.js";

type Locale = TranslationLanguage | "bg";
type Category = "goods" | "services" | "mixed";

interface Labels {
  goods: string;
  mixed: string;
  item: string;
  discount: string;
  deliveryAddress: string;
  deliveryDate: string;
  itemDate: string;
}

const labels: Record<Locale, Labels> = {
  bg: {
    goods: "Доставка на стоки", mixed: "Доставка на стоки и услуги",
    item: "Описание", discount: "Отстъпка без ДДС",
    deliveryAddress: "Адрес на доставка", deliveryDate: "Дата на доставка", itemDate: "Дата на операцията",
  },
  fr: {
    goods: "Livraisons de biens", mixed: "Livraisons de biens et prestations de services",
    item: "Désignation", discount: "Remise HT",
    deliveryAddress: "Adresse de livraison", deliveryDate: "Date de livraison", itemDate: "Date de l’opération",
  },
  en: {
    goods: "Supply of goods", mixed: "Supply of goods and services",
    item: "Description", discount: "Discount excl. VAT",
    deliveryAddress: "Delivery address", deliveryDate: "Delivery date", itemDate: "Transaction date",
  },
  de: {
    goods: "Warenlieferungen", mixed: "Warenlieferungen und Dienstleistungen",
    item: "Bezeichnung", discount: "Rabatt ohne MwSt.",
    deliveryAddress: "Lieferanschrift", deliveryDate: "Lieferdatum", itemDate: "Liefer- oder Leistungsdatum",
  },
  es: {
    goods: "Entregas de bienes", mixed: "Entregas de bienes y prestaciones de servicios",
    item: "Descripción", discount: "Descuento sin IVA",
    deliveryAddress: "Dirección de entrega", deliveryDate: "Fecha de entrega", itemDate: "Fecha de la operación",
  },
  it: {
    goods: "Cessioni di beni", mixed: "Cessioni di beni e prestazioni di servizi",
    item: "Descrizione", discount: "Sconto IVA esclusa",
    deliveryAddress: "Indirizzo di consegna", deliveryDate: "Data di consegna", itemDate: "Data dell’operazione",
  },
  nl: {
    goods: "Levering van goederen", mixed: "Levering van goederen en diensten",
    item: "Omschrijving", discount: "Korting excl. btw",
    deliveryAddress: "Afleveradres", deliveryDate: "Leverdatum", itemDate: "Transactiedatum",
  },
  pt: {
    goods: "Transmissões de bens", mixed: "Transmissões de bens e prestações de serviços",
    item: "Descrição", discount: "Desconto sem IVA",
    deliveryAddress: "Morada de entrega", deliveryDate: "Data de entrega", itemDate: "Data da operação",
  },
  ru: {
    goods: "Поставка товаров", mixed: "Поставка товаров и оказание услуг",
    item: "Наименование", discount: "Скидка без НДС",
    deliveryAddress: "Адрес доставки", deliveryDate: "Дата поставки", itemDate: "Дата операции",
  },
  pl: {
    goods: "Dostawa towarów", mixed: "Dostawa towarów i świadczenie usług",
    item: "Opis", discount: "Rabat netto",
    deliveryAddress: "Adres dostawy", deliveryDate: "Data dostawy", itemDate: "Data transakcji",
  },
  tr: {
    goods: "Mal teslimi", mixed: "Mal teslimi ve hizmet sunumu",
    item: "Açıklama", discount: "KDV hariç indirim",
    deliveryAddress: "Teslimat adresi", deliveryDate: "Teslimat tarihi", itemDate: "İşlem tarihi",
  },
  ro: {
    goods: "Livrări de bunuri", mixed: "Livrări de bunuri și prestări de servicii",
    item: "Denumire", discount: "Reducere fără TVA",
    deliveryAddress: "Adresa de livrare", deliveryDate: "Data livrării", itemDate: "Data operațiunii",
  },
  uk: {
    goods: "Постачання товарів", mixed: "Постачання товарів і надання послуг",
    item: "Найменування", discount: "Знижка без ПДВ",
    deliveryAddress: "Адреса доставки", deliveryDate: "Дата постачання", itemDate: "Дата операції",
  },
  vi: {
    goods: "Cung cấp hàng hóa", mixed: "Cung cấp hàng hóa và dịch vụ",
    item: "Mô tả", discount: "Chiết khấu trước thuế GTGT",
    deliveryAddress: "Địa chỉ giao hàng", deliveryDate: "Ngày giao hàng", itemDate: "Ngày giao dịch",
  },
  id: {
    goods: "Penyerahan barang", mixed: "Penyerahan barang dan penyediaan jasa",
    item: "Uraian", discount: "Diskon sebelum PPN",
    deliveryAddress: "Alamat pengiriman", deliveryDate: "Tanggal penyerahan", itemDate: "Tanggal transaksi",
  },
  ar: {
    goods: "توريد السلع", mixed: "توريد السلع وتقديم الخدمات",
    item: "الوصف", discount: "الخصم قبل ضريبة القيمة المضافة",
    deliveryAddress: "عنوان التسليم", deliveryDate: "تاريخ التسليم", itemDate: "تاريخ المعاملة",
  },
  hi: {
    goods: "माल की आपूर्ति", mixed: "माल और सेवाओं की आपूर्ति",
    item: "विवरण", discount: "वैट से पहले छूट",
    deliveryAddress: "डिलीवरी का पता", deliveryDate: "डिलीवरी की तारीख", itemDate: "लेनदेन की तारीख",
  },
  ja: {
    goods: "商品の引渡し", mixed: "商品の引渡しおよび役務の提供",
    item: "摘要", discount: "値引額（税抜）",
    deliveryAddress: "納品先住所", deliveryDate: "納品日", itemDate: "取引日",
  },
  ko: {
    goods: "재화 공급", mixed: "재화 공급 및 서비스 제공",
    item: "품목", discount: "할인액(부가세 제외)",
    deliveryAddress: "배송지 주소", deliveryDate: "인도일", itemDate: "거래일",
  },
  zh: {
    goods: "销售货物", mixed: "销售货物及提供服务",
    item: "项目名称", discount: "折扣额（不含税）",
    deliveryAddress: "收货地址", deliveryDate: "交货日期", itemDate: "交易日期",
  },
  bn: {
    goods: "পণ্য সরবরাহ", mixed: "পণ্য সরবরাহ ও সেবা প্রদান",
    item: "বিবরণ", discount: "মূসক বাদে ছাড়",
    deliveryAddress: "সরবরাহের ঠিকানা", deliveryDate: "সরবরাহের তারিখ", itemDate: "লেনদেনের তারিখ",
  },
};

export function categoryLabel(locale: Locale, kind: Category): string {
  if (kind === "services") return locale === "bg" ? "Доставка на услуги" : terms[locale].services;
  return labels[locale][kind];
}

export function itemLabel(locale: Locale): string {
  return labels[locale].item;
}

export function discountLabel(locale: Locale): string {
  return labels[locale].discount;
}

export function deliveryAddressLabel(locale: Locale): string {
  return labels[locale].deliveryAddress;
}

export function deliveryDateLabel(locale: Locale): string {
  return labels[locale].deliveryDate;
}

export function itemDateLabel(locale: Locale): string {
  return labels[locale].itemDate;
}
