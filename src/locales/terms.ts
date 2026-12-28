import type { TranslationLanguage } from "../model.js";

interface Terms {
  legalForm: string;
  capital: string;
  registry: string;
  services: string;
  debits: string;
  sellerAddress: string;
  customerAddress: string;
  order: string;
  serviceDate: string;
  dueDate: string;
  discount: string;
  lateRate: string;
  recovery: string;
}

export const terms = {
  fr: {
    legalForm: "Forme juridique", capital: "Capital social", registry: "RCS",
    services: "Prestations de services", debits: "Option pour le paiement de la taxe d’après les débits",
    sellerAddress: "Adresse de facturation du vendeur", customerAddress: "Adresse de facturation du client",
    order: "Bon de commande", serviceDate: "Date de prestation", dueDate: "Échéance",
    discount: "Escompte pour paiement anticipé", lateRate: "Taux des pénalités de retard",
    recovery: "Indemnité forfaitaire pour frais de recouvrement en cas de retard",
  },
  en: {
    legalForm: "Legal form", capital: "Share capital", registry: "Trade and Companies Register",
    services: "Services", debits: "Option to pay VAT on invoicing",
    sellerAddress: "Supplier billing address", customerAddress: "Customer billing address",
    order: "Purchase order", serviceDate: "Service date", dueDate: "Due date",
    discount: "Early payment discount", lateRate: "Late payment rate",
    recovery: "Fixed recovery fee for late payment",
  },
  de: {
    legalForm: "Rechtsform", capital: "Gesellschaftskapital", registry: "Handelsregister",
    services: "Dienstleistungen", debits: "Option zur Umsatzsteuerzahlung bei Rechnungsstellung",
    sellerAddress: "Rechnungsanschrift des Verkäufers", customerAddress: "Rechnungsanschrift des Kunden",
    order: "Bestellung", serviceDate: "Leistungsdatum", dueDate: "Fälligkeit",
    discount: "Skonto bei vorzeitiger Zahlung", lateRate: "Verzugszinssatz",
    recovery: "Beitreibungskostenpauschale bei Zahlungsverzug",
  },
  es: {
    legalForm: "Forma jurídica", capital: "Capital social", registry: "Registro Mercantil",
    services: "Prestación de servicios", debits: "Opción de pago del IVA al facturar",
    sellerAddress: "Dirección de facturación del proveedor", customerAddress: "Dirección de facturación del cliente",
    order: "Orden de compra", serviceDate: "Fecha del servicio", dueDate: "Vencimiento",
    discount: "Descuento por pronto pago", lateRate: "Tipo de interés de demora",
    recovery: "Indemnización fija por costes de cobro en caso de demora",
  },
  it: {
    legalForm: "Forma giuridica", capital: "Capitale sociale", registry: "Registro delle imprese",
    services: "Prestazioni di servizi", debits: "Opzione per il pagamento dell’IVA alla fatturazione",
    sellerAddress: "Indirizzo di fatturazione del fornitore", customerAddress: "Indirizzo di fatturazione del cliente",
    order: "Ordine di acquisto", serviceDate: "Data della prestazione", dueDate: "Scadenza",
    discount: "Sconto per pagamento anticipato", lateRate: "Tasso di mora",
    recovery: "Indennizzo forfettario per spese di recupero in caso di ritardo",
  },
  nl: {
    legalForm: "Rechtsvorm", capital: "Maatschappelijk kapitaal", registry: "Handelsregister",
    services: "Dienstverlening", debits: "Keuze voor btw-afdracht bij facturering",
    sellerAddress: "Factuuradres leverancier", customerAddress: "Factuuradres klant",
    order: "Inkooporder", serviceDate: "Datum dienstverlening", dueDate: "Vervaldatum",
    discount: "Korting bij vervroegde betaling", lateRate: "Vertragingsrente",
    recovery: "Vaste vergoeding voor incassokosten bij te late betaling",
  },
  pt: {
    legalForm: "Forma jurídica", capital: "Capital social", registry: "Registo comercial",
    services: "Prestação de serviços", debits: "Opção pelo pagamento do IVA na faturação",
    sellerAddress: "Morada de faturação do fornecedor", customerAddress: "Morada de faturação do cliente",
    order: "Nota de encomenda", serviceDate: "Data da prestação", dueDate: "Vencimento",
    discount: "Desconto por pagamento antecipado", lateRate: "Taxa de juros de mora",
    recovery: "Indemnização fixa por despesas de cobrança em caso de atraso",
  },
  ru: {
    legalForm: "Правовая форма", capital: "Уставный капитал", registry: "Торговый реестр",
    services: "Оказание услуг", debits: "Выбрана уплата НДС при выставлении счёта",
    sellerAddress: "Расчётный адрес поставщика", customerAddress: "Расчётный адрес клиента",
    order: "Заказ на закупку", serviceDate: "Дата оказания услуги", dueDate: "Срок оплаты",
    discount: "Скидка за досрочную оплату", lateRate: "Ставка пени за просрочку",
    recovery: "Фиксированная компенсация расходов на взыскание при просрочке",
  },
  pl: {
    legalForm: "Forma prawna", capital: "Kapitał zakładowy", registry: "Rejestr handlowy",
    services: "Świadczenie usług", debits: "Wybrano płatność VAT w chwili wystawienia faktury",
    sellerAddress: "Adres rozliczeniowy dostawcy", customerAddress: "Adres rozliczeniowy klienta",
    order: "Zamówienie", serviceDate: "Data wykonania usługi", dueDate: "Termin płatności",
    discount: "Rabat za wcześniejszą płatność", lateRate: "Stawka odsetek za opóźnienie",
    recovery: "Ryczałt za koszty odzyskiwania należności w razie opóźnienia",
  },
  tr: {
    legalForm: "Şirket türü", capital: "Sermaye", registry: "Ticaret sicili",
    services: "Hizmet sunumu", debits: "Fatura düzenlendiğinde KDV ödeme seçeneği",
    sellerAddress: "Satıcının fatura adresi", customerAddress: "Müşterinin fatura adresi",
    order: "Satın alma siparişi", serviceDate: "Hizmet tarihi", dueDate: "Son ödeme tarihi",
    discount: "Erken ödeme indirimi", lateRate: "Gecikme faizi oranı",
    recovery: "Geç ödemede sabit tahsilat gideri tazminatı",
  },
  ro: {
    legalForm: "Formă juridică", capital: "Capital social", registry: "Registrul comerțului",
    services: "Prestări de servicii", debits: "Opțiune pentru plata TVA la facturare",
    sellerAddress: "Adresa de facturare a furnizorului", customerAddress: "Adresa de facturare a clientului",
    order: "Comandă de achiziție", serviceDate: "Data prestării", dueDate: "Scadență",
    discount: "Reducere pentru plata anticipată", lateRate: "Rata penalităților de întârziere",
    recovery: "Despăgubire fixă pentru costurile de recuperare în caz de întârziere",
  },
  uk: {
    legalForm: "Правова форма", capital: "Статутний капітал", registry: "Торговий реєстр",
    services: "Надання послуг", debits: "Обрано сплату ПДВ під час виставлення рахунку",
    sellerAddress: "Платіжна адреса постачальника", customerAddress: "Платіжна адреса клієнта",
    order: "Замовлення на закупівлю", serviceDate: "Дата надання послуги", dueDate: "Строк оплати",
    discount: "Знижка за дострокову оплату", lateRate: "Ставка пені за прострочення",
    recovery: "Фіксована компенсація витрат на стягнення в разі прострочення",
  },
  vi: {
    legalForm: "Loại hình doanh nghiệp", capital: "Vốn điều lệ", registry: "Đăng ký thương mại",
    services: "Cung cấp dịch vụ", debits: "Chọn nộp thuế GTGT khi lập hóa đơn",
    sellerAddress: "Địa chỉ thanh toán của bên bán", customerAddress: "Địa chỉ thanh toán của khách hàng",
    order: "Đơn đặt hàng", serviceDate: "Ngày cung cấp dịch vụ", dueDate: "Hạn thanh toán",
    discount: "Chiết khấu thanh toán sớm", lateRate: "Mức phạt chậm thanh toán",
    recovery: "Khoản bồi thường cố định cho chi phí thu hồi nợ khi chậm thanh toán",
  },
  id: {
    legalForm: "Bentuk badan usaha", capital: "Modal saham", registry: "Daftar perusahaan",
    services: "Penyediaan jasa", debits: "Pilihan pembayaran PPN saat faktur diterbitkan",
    sellerAddress: "Alamat penagihan pemasok", customerAddress: "Alamat penagihan pelanggan",
    order: "Pesanan pembelian", serviceDate: "Tanggal layanan", dueDate: "Jatuh tempo",
    discount: "Diskon pembayaran lebih awal", lateRate: "Tarif denda keterlambatan",
    recovery: "Biaya penagihan tetap untuk keterlambatan pembayaran",
  },
  ar: {
    legalForm: "الشكل القانوني", capital: "رأس المال", registry: "السجل التجاري",
    services: "تقديم الخدمات", debits: "اختيار دفع ضريبة القيمة المضافة عند إصدار الفاتورة",
    sellerAddress: "عنوان فوترة المورد", customerAddress: "عنوان فوترة العميل",
    order: "أمر الشراء", serviceDate: "تاريخ تقديم الخدمة", dueDate: "تاريخ الاستحقاق",
    discount: "خصم السداد المبكر", lateRate: "نسبة غرامة التأخير",
    recovery: "تعويض ثابت عن تكاليف التحصيل عند التأخر في السداد",
  },
  hi: {
    legalForm: "कानूनी स्वरूप", capital: "शेयर पूंजी", registry: "व्यापार रजिस्टर",
    services: "सेवा की आपूर्ति", debits: "चालान जारी करते समय वैट भुगतान का विकल्प",
    sellerAddress: "आपूर्तिकर्ता का बिलिंग पता", customerAddress: "ग्राहक का बिलिंग पता",
    order: "खरीद आदेश", serviceDate: "सेवा की तिथि", dueDate: "भुगतान की अंतिम तिथि",
    discount: "शीघ्र भुगतान पर छूट", lateRate: "विलंब शुल्क की दर",
    recovery: "देर से भुगतान पर वसूली खर्च के लिए निश्चित मुआवजा",
  },
  ja: {
    legalForm: "法人形態", capital: "資本金", registry: "商業登記",
    services: "役務の提供", debits: "請求書発行時に付加価値税を納付する方式を選択",
    sellerAddress: "売主の請求先住所", customerAddress: "顧客の請求先住所",
    order: "注文書", serviceDate: "役務提供日", dueDate: "支払期限",
    discount: "早期支払割引", lateRate: "遅延損害金の利率",
    recovery: "支払遅延時の回収費用に対する定額補償金",
  },
  ko: {
    legalForm: "법인 형태", capital: "자본금", registry: "상업 등기",
    services: "서비스 제공", debits: "청구서 발행 시 부가가치세 납부 방식 선택",
    sellerAddress: "공급자 청구 주소", customerAddress: "고객 청구 주소",
    order: "구매 주문서", serviceDate: "서비스 제공일", dueDate: "지급 기한",
    discount: "조기 지급 할인", lateRate: "연체 이율",
    recovery: "지급 지연 시 채권 추심 비용에 대한 정액 보상금",
  },
  zh: {
    legalForm: "企业法律形式", capital: "注册资本", registry: "商业和公司登记",
    services: "提供服务", debits: "选择在开票时缴纳增值税",
    sellerAddress: "供应商账单地址", customerAddress: "客户账单地址",
    order: "采购订单", serviceDate: "服务日期", dueDate: "付款截止日",
    discount: "提前付款折扣", lateRate: "逾期付款罚息率",
    recovery: "逾期付款时追收费用的固定补偿金",
  },
  bn: {
    legalForm: "আইনি কাঠামো", capital: "শেয়ার মূলধন", registry: "বাণিজ্য নিবন্ধন",
    services: "সেবা প্রদান", debits: "চালান ইস্যুর সময় মূসক পরিশোধের বিকল্প",
    sellerAddress: "সরবরাহকারীর বিলের ঠিকানা", customerAddress: "গ্রাহকের বিলের ঠিকানা",
    order: "ক্রয়াদেশ", serviceDate: "সেবার তারিখ", dueDate: "পরিশোধের শেষ তারিখ",
    discount: "আগাম পরিশোধে ছাড়", lateRate: "বিলম্ব জরিমানার হার",
    recovery: "পরিশোধে বিলম্ব হলে পাওনা আদায়ের খরচের জন্য নির্দিষ্ট ক্ষতিপূরণ",
  },
} satisfies Record<TranslationLanguage, Terms>;
