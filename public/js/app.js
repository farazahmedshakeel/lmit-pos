import { qrSvg } from './qr.js';
import { initSmart } from './smart.js';
import { openLabelDesigner } from './labels.js';
import { pickPaper, withPaper, thermalCss, reportBaseCss } from './paper.js';
import { initOffline, newRef, enqueue, pendingCount } from './offline.js';
import { parseProductRows } from './import.js';
import { initPrinting, printHtmlInFrame, fitAutoPageHeight } from './printing.js';
import { showPrintPreview } from './print-preview.js';
import { initPrintersUI } from './printers-ui.js';
import { initAlerts } from './alerts.js';
import { initRecovery } from './recovery.js';
import { friendlyMessage, isTechnicalText } from './friendly.js';
import { configReady, siteConfig } from './site-config.js';
import { UI_BN, UI_UR, T_BN, T_UR } from './i18n-extra.js';

// All days use Saudi time (UTC+3), the same day boundary as the reports and employee days.
// Defined before state because todayStr() is used in the initial ranges.
const DAY_TZ = 10800000;
const dayKeyOf = (ts) => new Date(Number(ts) + DAY_TZ).toISOString().slice(0, 10);
function todayStr() { return dayKeyOf(Date.now()); }
const dayStart = (str) => Date.parse(`${str}T00:00:00+03:00`);
const dayEnd = (str) => dayStart(str) + 86400_000 - 1;

// ---------- state ----------
const state = {
  lang: localStorage.getItem('pos_lang') || 'ar',
  csrf: null, authed: false, needsSetup: false, needsEnrolment: false, needsOnboarding: false, dataReady: false, permList: null, features: null, user: null,
  products: [], settings: { seller: {}, store: {}, receipt: {}, prefix: 'SNS' }, zatca: null, zatcaBusy: false,
  branches: [], branchId: 0,
  cart: [], cartDiscount: 0, cartCustomer: null, cartNote: '', cartPayment: 'cash', cartPaid: '',
  posSel: [], posActive: -1, posView: localStorage.getItem('pos_catalog_view') === 'grid' ? 'grid' : (localStorage.getItem('pos_catalog_view') === 'list' ? 'list' : ((typeof window !== 'undefined' && window.innerWidth <= 760) ? 'grid' : 'list')), lastSale: null, posStock: 'all', posSort: 'name', posLimit: 80, posFiltersOpen: false, posDetailsOpen: false, focusScan: false, cashier: '',
  posMode: 'all', posAdv: { code: '', supplier: '', unit: '' }, posStats: null,
  posFavs: (() => { try { return JSON.parse(localStorage.getItem('pos_favorites') || '[]').map(Number).filter(Boolean); } catch { return []; } })(),
  posSheet: false,
  sidebarHidden: localStorage.getItem('pos_sidebar_hidden') === '1',
  stockQuery: '', stockView: 'all',
  category: '', query: '', invQuery: '', invBy: 'all', invSort: 'name', invCategory: '',
  view: 'dashboard', sales: [], report: null, dashboard: null, loaded: {},
  setup: null, lastBackupAt: localStorage.getItem('pos_last_backup') || '', showDiagnostics: false,
  customers: [], suppliers: [], purchases: [], expenses: [], employees: [], held: [], cash: null,
  printers: [], printJobs: [], alertsData: null,
  reportKind: 'sales_daily', reportRows: null, reportRange: { from: todayStr(), to: todayStr() },
  range: { from: todayStr(), to: todayStr() },
  settingsTab: localStorage.getItem('pos_settings_tab') || 'store', taxReport: null, taxRange: null,
  businessCategory: '', needsDesktop: false, desktopPromptShown: false, onlineReadOnly: false, cloudSummaries: null,
  onlineOptions: null, cloudOffline: false, cloudEmployee: '',
  internetOnline: typeof navigator === 'undefined' ? true : navigator.onLine,
};

// In the Windows app the local server checks the internet with Chrome's network
// stack (system proxy and certificates), so the app shows the same status as Chrome.
async function checkInternetStatus() {
  if (!window.snsDesktop) return navigator.onLine;
  try {
    const res = await fetch('/local-licence/status', { cache: 'no-store' });
    if (res.ok) { const data = await res.json(); return !!data.online; }
  } catch { /* fall back to the browser flag */ }
  return navigator.onLine;
}
const $app = document.getElementById('app');
const $modal = document.getElementById('modal-root');
let _smart = null;
const smart = () => {
  if (!_smart) _smart = initSmart({ state, esc, api, sar, toast, can, render: () => render() });
  return _smart;
};

const UI_FONT_KEY = 'pos_ui_font';
function uiFontSize() { try { const v = localStorage.getItem(UI_FONT_KEY); return ['normal', 'large', 'xlarge'].includes(v) ? v : 'normal'; } catch { return 'normal'; } }
function setUiFontSize(v) { const size = ['normal', 'large', 'xlarge'].includes(v) ? v : 'normal'; try { localStorage.setItem(UI_FONT_KEY, size); } catch { /* ignore */ } return size; }
function applyUiFont() { const v = uiFontSize(); const root = document.documentElement; root.classList.toggle('ui-font-large', v === 'large'); root.classList.toggle('ui-font-xlarge', v === 'xlarge'); }

const T = {
  ar: {
    app: 'نقطة بيع SnS', dashboard: 'لوحة التحكم', pos: 'البيع', inventory: 'المنتجات والمخزون', sales: 'المبيعات',
    reports: 'التقارير', settings: 'الإعدادات', logout: 'خروج', lang: 'English',
    search: 'ابحث عن منتج...', all: 'الكل', add_cart: 'أضف', out: 'نفذ', low: 'قليل',
    set_price: 'حدد السعر', no_results: 'لا توجد منتجات مطابقة.', cart: 'الطلب الحالي', empty_cart: 'الطلب فارغ. اضغط على منتج لإضافته.',
    discount: 'خصم (ر.س)', payment: 'طريقة الدفع', cashier: 'اسم الموظف',
    cash: 'نقداً', card: 'بطاقة', mada: 'مدى', other: 'أخرى',
    subtotal: 'الإجمالي قبل الخصم', discount_l: 'الخصم', net: 'الصافي قبل الضريبة',
    vat: 'ضريبة القيمة المضافة 15%', total: 'الإجمالي المستحق',
    checkout: 'إتمام البيع', clear: 'تفريغ',
    name_ar: 'الاسم بالعربية', name_en: 'الاسم بالإنجليزية', category: 'القسم', barcode: 'الباركود',
    import_csv: 'استيراد CSV / TSV', export_csv: 'تصدير CSV', data_tools: 'النسخ الاحتياطي والبيانات',
    backup: 'تنزيل نسخة احتياطية', backup_hint: 'ملف JSON يحوي المنتجات والمبيعات وإعدادات المتجر.',
    restore: 'استعادة من ملف', restore_hint: 'اختر ملف نسخة احتياطية أنشأه هذا التطبيق.',
    restore_title: 'استعادة نسخة احتياطية', restore_warn: 'تستبدل الاستعادة المنتجات والمبيعات والإعدادات الحالية بمحتوى الملف. لا يمكن التراجع بعد التأكيد.',
    req_title: 'هل أنت متأكد؟', req_body: 'لا يمكن الحذف أو إعادة تعيين البيانات مباشرة. سيتم إرسال طلب إلى المسؤول، وعند الموافقة عليه ينفذ الحذف.', req_submit: 'إرسال الطلب', req_sent: 'تم إرسال الطلب إلى المسؤول', req_reset: 'طلب إعادة تعيين حسابي', req_reset_hint: 'لا يمكن مسح بيانات الحساب بنفسك. أرسل طلباً وسيراجعه المسؤول.', req_reset_label: 'إعادة تعيين بيانات الحساب بالكامل', req_delete_label: 'حذف',
    restore_do: 'استعادة', restore_done: 'تمت الاستعادة', restore_bad: 'الملف ليس نسخة احتياطية صالحة.',
    onboard_title: 'بيانات المنشأة',
    onboard_sub: 'نستخدم هذه البيانات في الفواتير والإيصالات، ويمكنك تعديلها في أي وقت من الإعدادات.',
    onboard_business: 'بيانات المنشأة', onboard_team: 'فريق العمل',
    onboard_team_q: 'هل لديك موظفون يعملون معك؟',
    onboard_team_no: 'لا، أعمل وحدي', onboard_team_yes: 'نعم، لدي موظفون',
    onboard_add: 'إضافة موظف', onboard_finish: 'حفظ ومتابعة', onboard_saving: 'جارٍ الحفظ...',
    onboard_required: 'اسم المنشأة مطلوب.', onboard_emp_name: 'اسم الموظف', onboard_role: 'الدور',
    onboard_access: 'الصلاحيات', onboard_remove: 'إزالة', onboard_currency: 'العملة',
    onboard_vat_rate: 'نسبة الضريبة', onboard_keep_one: 'لا يمكن إزالة كل الموظفين.',
    onboard_done: 'تم حفظ بيانات المنشأة',
    about_tagline: 'كل عملية بيع، واضحة ومُدارة.',
    import_hint: 'ملف CSV أو TSV غير صالح: تأكد أنه يحتوي على عمود اسم المنتج على الأقل.',
    unit: 'الوحدة', cost: 'سعر التكلفة', expiry: 'تاريخ الانتهاء', stop_sale: 'إيقاف البيع',
    notes: 'ملاحظة', discount_pct: 'خصم %', tax_pct: 'ضريبة %', product_card: 'بطاقة الصنف',
    price_list: 'قائمة الأسعار', print_inventory: 'طباعة A4', search_by: 'البحث في',
    search_all: 'الكل', search_barcode: 'الباركود', search_name: 'الاسم', sort: 'الترتيب',
    sort_name: 'الاسم', sort_category: 'المجموعة', sort_stock: 'الكمية', sort_expiry: 'تاريخ الانتهاء',
    clear_filters: 'عرض الكل', total_products: 'عدد الأصناف', total_stock: 'إجمالي الكمية',
    retail_value: 'قيمة البيع', cost_value: 'قيمة التكلفة', low_stock_count: 'أصناف قليلة',
    sample_catalog: 'تحميل منتجات تجريبية', sample_hint: 'لا توجد منتجات بعد. حمّل كتالوجاً تجريبياً للتجربة.',
    margin: 'هامش الربح', no_expiry: 'بدون تاريخ', stop_sale_on: 'موقوف',
    branch_settings: 'إعدادات الفرع والمتجر', phone: 'رقم الهاتف', email: 'البريد الإلكتروني',
    currency_name: 'اسم العملة', decimal_currency: 'خانات العملة', decimal_quantity: 'خانات الكمية',
    allow_negative: 'السماح بالبيع عند نفاد الكمية والسالب', expiry_alert: 'تنبيه تواريخ الانتهاء عند فتح شاشة البيع',
    allow_loss: 'السماح بالبيع بسعر أقل من التكلفة', show_profit: 'إظهار الربح في تقارير المبيعات',
    merge_returns: 'دمج تسلسل المرتجعات مع المبيعات',
    price: 'السعر (ر.س)', stock: 'المخزون', low_stock: 'حد التنبيه', active: 'فعال',
    add_product: 'منتج جديد', edit: 'تعديل', del: 'حذف', save: 'حفظ', cancel: 'إلغاء',
    add: 'إضافة', minus: 'إنقاص', set_stock: 'ضبط المخزون', archived: 'مؤرشف',
    from: 'من تاريخ', to: 'إلى تاريخ', apply: 'تطبيق', show: 'عرض',
    number: 'رقم الفاتورة', time: 'الوقت', status: 'الحالة', view_r: 'استعراض',
    completed: 'مكتملة', voided: 'ملغاة', void: 'إلغاء الفاتورة', confirm_void: 'هل تريد إلغاء هذه الفاتورة؟ سيُعاد المخزون.',
    refunded: 'مسترجعة', partial_refund: 'مسترجعة جزئياً', name_required_hint: 'أدخل الاسم بالعربية أو الإنجليزية.',
    sales_count: 'عدد الفواتير', gross_t: 'الإجمالي', vat_t: 'الضريبة', net_t: 'الصافي',
    avg_t: 'متوسط الفاتورة', by_payment: 'حسب طريقة الدفع', top_products: 'الأكثر مبيعاً',
    low_stock_alerts: 'تنبيهات المخزون', no_alerts: 'لا توجد تنبيهات.', start_selling: 'ابدأ البيع',
    qty: 'الكمية', seller_name: 'اسم المنشأة', vat_no: 'الرقم الضريبي', address: 'العنوان',
    street_name: 'اسم الشارع', building_no: 'رقم المبنى', district: 'الحي', city: 'المدينة', postal: 'الرمز البريدي',
    prefix: 'بادئة رقم الفاتورة', receipt_design: 'تصميم الإيصال',
    header_ar: 'ترويسة عربية', header_en: 'ترويسة إنجليزية', footer_ar: 'تذييل عربي', footer_en: 'تذييل إنجليزي',
    show_logo: 'إظهار شعار المتجر', width: 'عرض الورق', font: 'حجم الخط',
    store_logo: 'شعار المتجر', logo_hint: 'PNG أو JPG أو WebP، حتى 100 كيلوبايت. يُحفظ في هذا المتصفح فقط ويُطبق عند الحفظ.',
    remove_logo: 'إزالة الشعار', logo_type: 'استخدم صورة PNG أو JPG أو WebP.',
    logo_size: 'حجم الشعار يجب أن يكون 100 كيلوبايت أو أقل.',
    receipt_lang: 'لغة الإيصال', auto_lang: 'حسب لغة الواجهة',
    show_hijri: 'إظهار التاريخ الهجري', show_vat_lines: 'تفصيل الضريبة لكل صنف',
    auto_print: 'طباعة الإيصال تلقائياً بعد البيع',
    preview: 'معاينة', password: 'كلمة المرور', current_pass: 'كلمة المرور الحالية', new_pass: 'كلمة المرور الجديدة',
    change_pass: 'تغيير كلمة المرور', setup_title: 'إنشاء الحساب', setup_sub: 'أول استخدام. أنشئ بيانات دخول المسؤول.',
    login_title: 'تسجيل الدخول', login_sub: 'سجّل الدخول للمتابعة.',
    login_ident: 'البريد الإلكتروني أو اسم الموظف', password_or_pin: 'كلمة المرور أو رمز الدخول',
    login_hint: 'الموظفون: الاسم ورمز الدخول. المسؤول: البريد وكلمة المرور، أو كلمة المرور فقط إن لم يُضف بريد.',
    email_optional: 'البريد الإلكتروني (اختياري)', signin_email: 'البريد الإلكتروني للدخول', signin_card: 'الدخول وكلمة المرور',
    email_hint: 'يُستخدم مع كلمة المرور للدخول. اتركه فارغاً للدخول بكلمة المرور فقط.',
    email_required_hint: 'ستدخل بهذا البريد الإلكتروني وكلمة المرور أدناه.',
    email_hint_req: 'مطلوب. تدخل بهذا البريد الإلكتروني مع كلمة المرور.',
    sub_number: 'رقم الاشتراك', sub_expires: 'ساري حتى', sub_plan: 'الخطة',
    sub_active: 'ساري', sub_ended: 'منتهي', sub_days_left: 'باقٍ {n} يوماً', sub_day_left: 'باقٍ يوم واحد',
    sub_none: 'بدون تاريخ انتهاء',
    contact_title: 'المبيعات والدعم', contact_note: 'لشراء أنظمة ERP أو لطلب الدعم داخل التطبيق.',
    simplified: 'فاتورة ضريبية مبسطة', simplified_en: 'Simplified Tax Invoice',
    print: 'طباعة', close: 'إغلاق', back: 'عودة',
    vat_missing_warn: 'أضف الرقم الضريبي من الإعدادات ليصبح رمز QR صالحاً.',
    required: 'هذا الحقل مطلوب', saved: 'تم الحفظ', hash: 'بصمة السلسلة',
    settings_intro: 'إدارة بيانات المنشأة والمتجر والضريبة والإيصالات والأمان من مكان واحد.',
    settings_group_business: 'بيانات المنشأة', settings_group_business_hint: 'الهوية والعنوان الذين يظهران في الفواتير والتقارير.',
    settings_group_store: 'المتجر والمبيعات والضريبة', settings_group_store_hint: 'بيانات التواصل والعملة وسلوك البيع وإعدادات الضريبة.',
    settings_group_receipt: 'الإيصال والطباعة', settings_group_receipt_hint: 'صمّم الإيصال واختر اللغة والمقاس وعاين النتيجة قبل الحفظ.',
    settings_group_system: 'البيانات والأمان', settings_group_system_hint: 'النسخ الاحتياطي وكلمة المرور.',
    business_identity: 'هوية المنشأة', business_address: 'عنوان المنشأة', invoice_numbering: 'ترقيم الفواتير',
    store_contact: 'بيانات التواصل', currency_precision: 'العملة والدقة', tax_settings: 'الضريبة', sales_behavior: 'سلوك البيع',
    receipt_layout: 'التخطيط والمقاس', receipt_content: 'نصوص الإيصال', receipt_details: 'بيانات تظهر في الإيصال',
    receipt_tax: 'الضريبة والبيانات القانونية', receipt_output: 'الدفع والطباعة', preview_language: 'لغة المعاينة',
    barcode_optional_hint: 'رمز QR يظهر دائماً. الباركود اختياري ويمكن تفعيله عند الحاجة.',
    receipt_phone: 'هاتف الإيصال', receipt_phone_hint: 'اتركه فارغاً لاستخدام هاتف المتجر أو رقم المنشأة.',
    quick_discount: 'خصم سريع', quick_actions: 'أوامر سريعة', quick_actions_hint: 'ابحث عن شاشة أو إجراء ثم اضغط Enter.',
    quick_actions_empty: 'لا توجد نتائج', pos_f2_charge: 'تحصيل الطلب', pos_f2_print: 'طباعة آخر إيصال',
    pos_f2_hint: 'تحصيل الطلب وطباعة الإيصال', sale_completed: 'تم إتمام البيع. اضغط F5 لطباعة الإيصال.',
    receipt_language: 'لغة الإيصال', lang_auto: 'حسب لغة الواجهة',
    cashier_pos: 'موضع اسم الموظف', pos_center: 'في الوسط', pos_left: 'يسار', pos_right: 'يمين',
    zatca_title: 'الفاتورة الإلكترونية: هيئة الزكاة والضريبة والجمارك',
    zatca_env: 'البيئة', zatca_env_sandbox: 'تجريبية (بوابة المطورين)', zatca_env_simulation: 'محاكاة (فاتورة)', zatca_env_production: 'الإنتاج (فاتورة)',
    zatca_serial: 'الرقم التسلسلي للجهاز', zatca_unit: 'اسم الجهاز', zatca_branch: 'الفرع', zatca_location: 'العنوان المسجل', zatca_industry: 'النشاط',
    zatca_prepare: 'تجهيز الجهاز للربط', zatca_prepared: 'تم تجهيز الجهاز',
    zatca_otp: 'رمز الربط (OTP)', zatca_onboard: 'ربط الجهاز',
    zatca_checks: 'فحص الفواتير التجريبية', zatca_prod: 'تشغيل الفواتير الفعلية',
    zatca_active: 'مفعّل: كل فاتورة تُوقّع وتُبلَّغ تلقائياً', zatca_pending: 'فواتير بانتظار الإبلاغ', zatca_retry: 'إعادة إرسال الفواتير المعلقة',
    zatca_icv: 'عدد الفواتير الموقعة', zatca_cert_exp: 'انتهاء الشهادة', zatca_download_xml: 'ملف الفاتورة (XML)',
    zatca_sandbox_vat: 'البيئة التجريبية تتطلب الرقم الضريبي 399999999900003 (غيّره في بطاقة المتجر بالأعلى ثم أعد التجهيز).',
    zatca_otp_hint: 'الرمز يُولَّد من بوابة فاتورة (صالح ساعة واحدة).',
    zatca_step: 'الخطوة', zatca_reported: 'تم الإبلاغ', zatca_csid_ok: 'تم ربط الجهاز بنجاح', zatca_checked_ok: 'اجتاز الجهاز الفحوصات',
    zatca_s1: 'تجهيز الجهاز', zatca_s2: 'إدخال رمز الربط', zatca_s3: 'فحص الفواتير', zatca_s4: 'التشغيل',
    zatca_advanced: 'إعدادات متقدمة', zatca_prod_hint: 'بعد التشغيل تُوقَّع كل فاتورة وتبلَّغ لهيئة الزكاة تلقائياً.',
  },
  en: {
    app: 'SnS POS', dashboard: 'Dashboard', pos: 'Sell', inventory: 'Products', sales: 'Sales',
    reports: 'Reports', settings: 'Settings', logout: 'Sign out', lang: 'বাংলা',
    search: 'Search products...', all: 'All', add_cart: 'Add', out: 'Out', low: 'Low',
    set_price: 'Set price', no_results: 'No matching products.', cart: 'Current order', empty_cart: 'Cart is empty. Tap a product to add it.',
    discount: 'Discount (SAR)', payment: 'Payment', cashier: 'Cashier',
    cash: 'Cash', card: 'Card', mada: 'Mada', other: 'Other',
    subtotal: 'Subtotal', discount_l: 'Discount', net: 'Net before VAT',
    vat: 'VAT 15%', total: 'Total due',
    checkout: 'Charge', clear: 'Clear',
    name_ar: 'Arabic name', name_en: 'English name', category: 'Category', barcode: 'Barcode',
    import_csv: 'Import CSV / TSV', export_csv: 'Export CSV', data_tools: 'Backup & data',
    backup: 'Download backup', backup_hint: 'A JSON file with products, sales, and store settings.',
    restore: 'Restore from file', restore_hint: 'Choose a backup file this app created.',
    restore_title: 'Restore a backup', restore_warn: 'Restoring replaces the current products, sales and settings with the contents of the file. This cannot be undone.',
    req_title: 'Are you sure?', req_body: 'Data cannot be deleted or reset directly. A request will be sent to the administrator and the deletion happens only if they approve it.', req_submit: 'Submit request', req_sent: 'Request sent to the administrator', req_reset: 'Request account reset', req_reset_hint: 'You cannot erase your account data yourself. Submit a request and the administrator will review it.', req_reset_label: 'Reset all account data', req_delete_label: 'Delete',
    restore_do: 'Restore', restore_done: 'Backup restored', restore_bad: 'That file is not a valid backup.',
    onboard_title: 'Business details',
    onboard_sub: 'These details appear on your invoices and receipts. You can change them anytime in settings.',
    onboard_business: 'Business details', onboard_team: 'Your team',
    onboard_team_q: 'Do you have employees working with you?',
    onboard_team_no: 'No, just me', onboard_team_yes: 'Yes, I have employees',
    onboard_add: 'Add employee', onboard_finish: 'Save and continue', onboard_saving: 'Saving...',
    onboard_required: 'Business name is required.', onboard_emp_name: 'Employee name', onboard_role: 'Role',
    onboard_access: 'Can access', onboard_remove: 'Remove', onboard_currency: 'Currency',
    onboard_vat_rate: 'VAT rate', onboard_keep_one: 'Keep at least one employee on the list.',
    onboard_done: 'Business details saved',
    about_tagline: 'Every sale, clearly managed.',
    import_hint: 'That CSV or TSV file does not look right. Make sure it has at least a product name column.',
    unit: 'Unit', cost: 'Cost price', expiry: 'Expiry date', stop_sale: 'Stop sale',
    notes: 'Note', discount_pct: 'Discount %', tax_pct: 'VAT %', product_card: 'Product card',
    price_list: 'Price list', print_inventory: 'Print A4', search_by: 'Search in',
    search_all: 'All', search_barcode: 'Barcode', search_name: 'Name', sort: 'Sort',
    sort_name: 'Name', sort_category: 'Group', sort_stock: 'Quantity', sort_expiry: 'Expiry date',
    clear_filters: 'View all', total_products: 'Products', total_stock: 'Total quantity',
    retail_value: 'Retail value', cost_value: 'Cost value', low_stock_count: 'Low stock',
    sample_catalog: 'Load sample products', sample_hint: 'No products yet. Load a sample catalog to try it.',
    margin: 'Margin', no_expiry: 'No expiry', stop_sale_on: 'Stopped',
    branch_settings: 'Branch & store settings', phone: 'Phone number', email: 'Email',
    currency_name: 'Currency name', decimal_currency: 'Currency decimals', decimal_quantity: 'Quantity decimals',
    allow_negative: 'Allow sales when stock runs out and allow negative stock', expiry_alert: 'Show expiry alerts when opening the sales screen',
    allow_loss: 'Allow sales below cost price', show_profit: 'Show profit in sales reports',
    merge_returns: 'Merge return invoice numbering with sales',
    price: 'Price (SAR)', stock: 'Stock', low_stock: 'Low stock at', active: 'Active',
    add_product: 'New product', edit: 'Edit', del: 'Delete', save: 'Save', cancel: 'Cancel',
    add: 'Add', minus: 'Remove', set_stock: 'Set stock', archived: 'Archived',
    from: 'From', to: 'To', apply: 'Apply', show: 'View',
    number: 'Invoice', time: 'Time', status: 'Status', view_r: 'View',
    completed: 'Completed', voided: 'Voided', void: 'Void invoice', confirm_void: 'Void this invoice? Stock will be restored.',
    refunded: 'Refunded', partial_refund: 'Partially Refunded', name_required_hint: 'Enter the name in Arabic or English.',
    sales_count: 'Invoices', gross_t: 'Gross', vat_t: 'VAT', net_t: 'Net',
    avg_t: 'Average ticket', by_payment: 'By payment', top_products: 'Top products',
    low_stock_alerts: 'Low stock alerts', no_alerts: 'No alerts.', start_selling: 'Start selling',
    qty: 'Qty', seller_name: 'Business name', vat_no: 'VAT number', address: 'Address',
    street_name: 'Street name', building_no: 'Building number', district: 'District', city: 'City', postal: 'Postal code',
    prefix: 'Invoice prefix', receipt_design: 'Receipt design',
    header_ar: 'Header (Arabic)', header_en: 'Header (English)', footer_ar: 'Footer (Arabic)', footer_en: 'Footer (English)',
    show_logo: 'Show store logo', width: 'Paper width', font: 'Font size',
    store_logo: 'Store logo', logo_hint: 'PNG, JPG or WebP, up to 100 KB. Stored in this browser only and applied when you save.',
    remove_logo: 'Remove logo', logo_type: 'Use a PNG, JPG or WebP image.',
    logo_size: 'The logo must be 100 KB or smaller.',
    receipt_lang: 'Receipt language', auto_lang: 'Follow app language',
    show_hijri: 'Show Hijri date', show_vat_lines: 'Per item VAT detail',
    auto_print: 'Print receipt automatically after checkout',
    preview: 'Preview', password: 'Password', current_pass: 'Current password', new_pass: 'New password',
    change_pass: 'Change password', setup_title: 'Create your account', setup_sub: 'First use. Create the manager sign-in.',
    login_title: 'Sign in', login_sub: 'Sign in to continue.',
    login_ident: 'Email or employee name', password_or_pin: 'Password or PIN',
    login_hint: 'Employees: your name and PIN. Manager: your email and password, or just the password if no email is set.',
    email_optional: 'Email (optional)', signin_email: 'Email for sign-in', signin_card: 'Sign-in & password',
    email_hint: 'Used with your password to sign in. Leave empty to sign in with the password only.',
    email_required_hint: 'You will sign in with this email and the password below.',
    email_hint_req: 'Required. You sign in with this email and your password.',
    sub_number: 'Subscription number', sub_expires: 'Active until', sub_plan: 'Plan',
    sub_active: 'Active', sub_ended: 'Expired', sub_days_left: '{n} days left', sub_day_left: '1 day left',
    sub_none: 'No expiry date',
    contact_title: 'Sales and support', contact_note: 'For ERP purchases or help in the app.',
    simplified: 'فاتورة ضريبية مبسطة', simplified_en: 'Simplified Tax Invoice',
    print: 'Print', close: 'Close', back: 'Back',
    vat_missing_warn: 'Add the VAT number in Settings to make the QR valid.',
    required: 'This field is required', saved: 'Saved', hash: 'Chain hash',
    settings_intro: 'Manage your business, store, tax, receipt, and security settings in one place.',
    settings_group_business: 'Business profile', settings_group_business_hint: 'The identity and address shown on invoices and reports.',
    settings_group_store: 'Store, sales & tax', settings_group_store_hint: 'Contact details, currency, sales behavior, and tax settings.',
    settings_group_receipt: 'Receipt & printing', settings_group_receipt_hint: 'Design the receipt, choose its language and paper size, and preview before saving.',
    settings_group_system: 'Data & security', settings_group_system_hint: 'Backups and password.',
    business_identity: 'Business identity', business_address: 'Business address', invoice_numbering: 'Invoice numbering',
    store_contact: 'Contact details', currency_precision: 'Currency & precision', tax_settings: 'Tax', sales_behavior: 'Sales behavior',
    receipt_layout: 'Layout & paper', receipt_content: 'Receipt text', receipt_details: 'Details shown on the receipt',
    receipt_tax: 'Tax & legal details', receipt_output: 'Payment & printing', preview_language: 'Preview language',
    barcode_optional_hint: 'The QR code is always included. The barcode is optional and can be enabled when needed.',
    receipt_phone: 'Receipt phone', receipt_phone_hint: 'Leave empty to use the store phone or business number.',
    quick_discount: 'Quick discount', quick_actions: 'Quick actions', quick_actions_hint: 'Search for a screen or action, then press Enter.',
    quick_actions_empty: 'No results', pos_f2_charge: 'Charge order', pos_f2_print: 'Print last receipt',
    pos_f2_hint: 'Charge the order and print the receipt', sale_completed: 'Sale completed. Press F5 to print the receipt.',
    receipt_language: 'Receipt language', lang_auto: 'Follow app language',
    cashier_pos: 'Employee name position', pos_center: 'Center', pos_left: 'Left', pos_right: 'Right',
    zatca_title: 'E-invoicing: ZATCA Phase 2',
    zatca_env: 'Environment', zatca_env_sandbox: 'Sandbox (developer portal)', zatca_env_simulation: 'Simulation (Fatoora)', zatca_env_production: 'Production (Fatoora)',
    zatca_serial: 'Device serial', zatca_unit: 'Device name', zatca_branch: 'Branch', zatca_location: 'Registered address', zatca_industry: 'Industry',
    zatca_prepare: 'Prepare device', zatca_prepared: 'Device prepared',
    zatca_otp: 'Pairing code (OTP)', zatca_onboard: 'Pair device',
    zatca_checks: 'Check sample invoices', zatca_prod: 'Go live',
    zatca_active: 'Active: every invoice is signed and reported automatically', zatca_pending: 'Invoices pending reporting', zatca_retry: 'Resend pending invoices',
    zatca_icv: 'Signed invoices', zatca_cert_exp: 'Certificate expires', zatca_download_xml: 'Invoice file (XML)',
    zatca_sandbox_vat: 'The sandbox requires VAT 399999999900003 (set it in the store card above, then prepare again).',
    zatca_otp_hint: 'The code is generated on the Fatoora portal (valid 1 hour).',
    zatca_step: 'Step', zatca_reported: 'Reported', zatca_csid_ok: 'Device paired', zatca_checked_ok: 'Checks passed',
    zatca_s1: 'Prepare device', zatca_s2: 'Enter pairing code', zatca_s3: 'Sample checks', zatca_s4: 'Go live',
    zatca_advanced: 'Advanced settings',     zatca_prod_hint: 'After going live, every invoice is signed and reported to ZATCA automatically.',
  },
};
// Bengali (Bangladesh) interface: start from the English copy so every key resolves.
// Receipt and sales language stay separate (receipt_lang setting).
T.bn = Object.assign({}, T.en);
T.ur = Object.assign({}, T.en);
// A few common Bangla labels (the rest fall back to English).
Object.assign(T.bn, {
  app: 'SnS POS',
  dashboard: 'ড্যাশবোর্ড',
  pos: 'বিক্রয় করুন',
  inventory: 'পণ্যসমূহ',
  sales: 'বিক্রয়',
  reports: 'রিপোর্টসমূহ',
  settings: 'সেটিংস',
  logout: 'সাইন আউট করুন',
  lang: 'اردو',
  search: 'পণ্য অনুসন্ধান করুন...',
  all: 'সবগুলো',
  add_cart: 'যোগ করুন',
  out: 'শেষ হয়ে গেছে',
  low: 'কম',
  set_price: 'দাম নির্ধারণ করুন',
  no_results: 'কোনো মিল আছে এমন পণ্য নেই।',
  cart: 'বর্তমান অর্ডার',
  empty_cart: 'কার্টটি খালি। এটি যোগ করতে একটি পণ্যে ট্যাপ করুন।',
  discount: 'ছাড় (SAR)',
  payment: 'পেমেন্ট',
  cashier: 'ক্যাশিয়ার',
  cash: 'নগদ',
  card: 'কার্ড',
  mada: 'Mada',
  other: 'অন্যান্য',
  subtotal: 'সাব-টোটাল',
  discount_l: 'ছাড়',
  net: 'ভ্যাট ছাড়াই নিট পরিমাণ',
  vat: 'ভ্যাট ১৫%',
  total: 'মোট প্রদেয়',
  checkout: 'চেকআউট',
  clear: 'মুছে ফেলুন',
  name_ar: 'আরবি নাম',
  name_en: 'ইংরেজি নাম',
  category: 'বিভাগ',
  barcode: 'বারকোড',
  import_csv: 'CSV / TSV আমদানি করুন',
  export_csv: 'CSV এক্সপোর্ট করুন',
  data_tools: 'ব্যাকআপ ও ডেটা',
  backup: 'ব্যাকআপ ডাউনলোড করুন',
  backup_hint: 'প্রোডাক্ট, সেলস এবং স্টোরের সেটিংস সম্বলিত একটি JSON ফাইল।',
  restore: 'ফাইল থেকে পুনরুদ্ধার করুন',
  restore_hint: 'এই অ্যাপের তৈরি করা একটি ব্যাকআপ ফাইল বেছে নিন।',
  restore_title: 'একটি ব্যাকআপ পুনরুদ্ধার করুন',
  restore_warn: 'পুনরুদ্ধার করা হলে বর্তমান প্রোডাক্ট, বিক্রয় এবং সেটিংস ফাইলটির বিষয়বস্তু দ্বারা প্রতিস্থাপিত হবে। এটি পূর্বাবস্থায় ফিরিয়ে আনা যাবে না।',
  req_title: 'আপনি কি নিশ্চিত?',
  req_body: 'ডেটা সরাসরি মুছে ফেলা বা রিসেট করা যাবে না। অ্যাডমিনিস্ট্রেটরের কাছে একটি অনুরোধ পাঠানো হবে এবং তিনি অনুমোদন করলে তবেই মুছে ফেলা হবে।',
  req_submit: 'অনুরোধ জমা দিন',
  req_sent: 'অ্যাডমিনিস্ট্রেটরের কাছে অনুরোধ পাঠানো হয়েছে',
  req_reset: 'অ্যাকাউন্ট রিসেট করার অনুরোধ করুন',
  req_reset_hint: 'আপনি নিজে আপনার অ্যাকাউন্টের ডেটা মুছে ফেলতে পারবেন না। একটি অনুরোধ জমা দিন এবং অ্যাডমিনিস্ট্রেটর এটি পর্যালোচনা করবেন।',
  req_reset_label: 'সমস্ত অ্যাকাউন্ট ডেটা রিসেট করুন',
  req_delete_label: 'মুছে ফেলুন',
  restore_do: 'পুনরুদ্ধার করুন',
  restore_done: 'ব্যাকআপ পুনরুদ্ধার করা হয়েছে',
  restore_bad: 'এই ফাইলটি একটি বৈধ ব্যাকআপ নয়।',
  onboard_title: 'ব্যবসায়ের বিবরণ',
  onboard_sub: 'এই বিবরণগুলি আপনার চালান এবং রসিদে দেখা যায়। আপনি সেটিংসে গিয়ে যে কোনও সময় সেগুলি পরিবর্তন করতে পারেন।',
  onboard_business: 'ব্যবসায়ের বিবরণ',
  onboard_team: 'আপনার টিম',
  onboard_team_q: 'আপনার সঙ্গে কি কোনও কর্মচারী কাজ করেন?',
  onboard_team_no: 'না, শুধু আমিই আছি',
  onboard_team_yes: 'হ্যাঁ, আমার কর্মচারী আছে',
  onboard_add: 'কর্মচারী যোগ করুন',
  onboard_finish: 'সেভ করুন এবং চালিয়ে যান',
  onboard_saving: 'সেভ করা হচ্ছে...',
  onboard_required: 'ব্যবসায়ের নাম আবশ্যক।',
  onboard_emp_name: 'কর্মচারীর নাম',
  onboard_role: 'পদবি',
  onboard_access: 'অ্যাক্সেস করতে পারেন',
  onboard_remove: 'সরান',
  onboard_currency: 'মুদ্রা',
  onboard_vat_rate: 'ভ্যাট হার',
  onboard_keep_one: 'তালিকায় অন্তত একজন কর্মচারীকে রাখুন।',
  onboard_done: 'ব্যবসায়ের বিবরণ সেভ করা হয়েছে',
  about_tagline: 'প্রতিটি বিক্রয়, স্পষ্টভাবে পরিচালিত।',
  import_hint: 'সেই CSV বা TSV ফাইলটি ঠিক মনে হচ্ছে না। নিশ্চিত করুন যে এতে অন্তত একটি প্রোডাক্টের নামের কলাম রয়েছে।',
  unit: 'ইউনিট',
  cost: 'ক্রয়মূল্য',
  expiry: 'মেয়াদ শেষ হওয়ার তারিখ',
  stop_sale: 'বিক্রয় বন্ধ করুন',
  notes: 'নোট',
  discount_pct: 'ছাড়ের %',
  tax_pct: 'ভ্যাট %',
  product_card: 'প্রোডাক্ট কার্ড',
  price_list: 'মূল্য তালিকা',
  print_inventory: 'A4 প্রিন্ট করুন',
  search_by: 'এখানে অনুসন্ধান করুন',
  search_all: 'সবগুলো',
  search_barcode: 'বারকোড',
  search_name: 'নাম',
  sort: 'সাজান',
  sort_name: 'নাম',
  sort_category: 'গ্রুপ',
  sort_stock: 'পরিমাণ',
  sort_expiry: 'মেয়াদ শেষ হওয়ার তারিখ',
  clear_filters: 'ফিল্টার সাফ করুন',
  total_products: 'প্রোডাক্টসমূহ',
  total_stock: 'মোট পরিমাণ',
  retail_value: 'খুচরা মূল্য',
  cost_value: 'মূল্যের পরিমাণ',
  low_stock_count: 'স্টকে কম আছে',
  sample_catalog: 'নমুনা প্রোডাক্ট লোড করুন',
  sample_hint: 'এখনও কোনও প্রোডাক্ট নেই। এটি ব্যবহার করে দেখতে একটি নমুনা ক্যাটালগ লোড করুন।',
  margin: 'মার্জিন',
  no_expiry: 'মেয়াদ নেই',
  stop_sale_on: 'বন্ধ করা হয়েছে',
  branch_settings: 'শাখা ও স্টোরের সেটিংস',
  phone: 'ফোন নম্বর',
  email: 'ইমেইল',
  currency_name: 'মুদ্রার নাম',
  decimal_currency: 'মুদ্রার দশমিক সংখ্যা',
  decimal_quantity: 'পরিমাণের দশমিক সংখ্যা',
  allow_negative: 'স্টক শেষ হয়ে গেলে বিক্রয় করার অনুমতি দিন এবং নেগেটিভ স্টক রাখার অনুমতি দিন',
  expiry_alert: 'সেলস স্ক্রিন খোলার সময় মেয়াদ শেষ হওয়ার সতর্কতা দেখান',
  allow_loss: 'মূল্যের চেয়ে কম দামে বিক্রয় করার অনুমতি দিন',
  show_profit: 'সেলস রিপোর্টে মুনাফা দেখান',
  merge_returns: 'রিটার্ন চালানের নম্বর বিক্রয় সংক্রান্ত নম্বরের সাথে মার্জ করুন',
  price: 'দাম (SAR)',
  stock: 'স্টক',
  low_stock: 'কম স্টক',
  active: 'সক্রিয়',
  add_product: 'নতুন প্রোডাক্ট',
  edit: 'সম্পাদনা করুন',
  del: 'মুছে ফেলুন',
  save: 'সেভ করুন',
  cancel: 'বাতিল করুন',
  add: 'যোগ করুন',
  minus: 'সরান',
  set_stock: 'স্টক সেট করুন',
  archived: 'আর্কাইভ করা হয়েছে',
  from: 'থেকে',
  to: 'পর্যন্ত',
  apply: 'প্রয়োগ করুন',
  show: 'দেখুন',
  number: 'চালান',
  time: 'সময়',
  status: 'স্থিতি',
  view_r: 'দেখুন',
  completed: 'সম্পন্ন হয়েছে',
  voided: 'বাতিল করা হয়েছে',
  void: 'চালান বাতিল করুন',
  confirm_void: 'এই চালানটি বাতিল করবেন? স্টক পুনরুদ্ধার করা হবে।',
  refunded: 'রিফান্ড করা হয়েছে',
  partial_refund: 'আংশিকভাবে রিফান্ড করা হয়েছে',
  name_required_hint: 'আরবি বা ইংরেজিতে নাম লিখুন।',
  sales_count: 'চালানসমূহ',
  gross_t: 'মোট',
  vat_t: 'ভ্যাট',
  net_t: 'নিট',
  avg_t: 'গড় টিকিটের মূল্য',
  by_payment: 'পেমেন্ট অনুযায়ী',
  top_products: 'সেরা প্রোডাক্টগুলি',
  low_stock_alerts: 'স্টক কম হওয়ার সতর্কতা',
  no_alerts: 'কোনও অ্যালার্ট নেই।',
  start_selling: 'বিক্রি করা শুরু করুন',
  qty: 'পরিমাণ',
  seller_name: 'ব্যবসায়ের নাম',
  vat_no: 'ভ্যাট নম্বর',
  address: 'ঠিকানা',
  street_name: 'রাস্তার নাম',
  building_no: 'বিল্ডিং নম্বর',
  district: 'জেলা',
  city: 'শহর',
  postal: 'পোস্টাল কোড',
  prefix: 'চালানের প্রিফিক্স',
  receipt_design: 'রসিদের ডিজাইন',
  header_ar: 'হেডার (আরবি)',
  header_en: 'হেডার (ইংরেজি)',
  footer_ar: 'ফুটার (আরবি)',
  footer_en: 'ফুটার (ইংরেজি)',
  show_logo: 'স্টোরের লোগো দেখান',
  width: 'কাগজের প্রস্থ',
  font: 'ফন্টের সাইজ',
  store_logo: 'দোকানের লোগো',
  logo_hint: 'PNG, JPG বা WebP, সর্বোচ্চ 100 KB। শুধুমাত্র এই ব্রাউজারে সংরক্ষিত এবং আপনি সেভ করার সময় প্রয়োগ করা হয়।',
  remove_logo: 'লোগো সরান',
  logo_type: 'একটি PNG, JPG বা WebP ইমেজ ব্যবহার করুন।',
  logo_size: 'লোগোটি অবশ্যই ১০০ KB বা তার থেকে ছোট হতে হবে।',
  receipt_lang: 'রসিদের ভাষা',
  auto_lang: 'অ্যাপের ভাষা অনুসরণ করুন',
  show_hijri: 'হিজরি তারিখ দেখান',
  show_vat_lines: 'প্রতিটি আইটেমের জন্য ভ্যাট বিবরণ',
  auto_print: 'চেকআউটের পরে অটোমেটিক্যালি রসিদ প্রিন্ট করুন',
  preview: 'প্রিভিউ',
  password: 'পাসওয়ার্ড',
  current_pass: 'বর্তমান পাসওয়ার্ড',
  new_pass: 'নতুন পাসওয়ার্ড',
  change_pass: 'পাসওয়ার্ড পরিবর্তন করুন',
  setup_title: 'আপনার অ্যাকাউন্ট তৈরি করুন',
  setup_sub: 'প্রথম ব্যবহার। ম্যানেজার সাইন-ইন তৈরি করুন।',
  login_title: 'সাইন ইন করুন',
  login_sub: 'চালিয়ে যেতে সাইন ইন করুন।',
  login_ident: 'ইমেল বা কর্মচারীর নাম',
  password_or_pin: 'পাসওয়ার্ড বা পিন',
  login_hint: 'কর্মচারীগণ: আপনার নাম এবং পিন। ম্যানেজার: আপনার ইমেল এবং পাসওয়ার্ড, অথবা যদি কোনও ইমেল সেট করা না থাকে তাহলে শুধুমাত্র পাসওয়ার্ড।',
  email_optional: 'ইমেল (ঐচ্ছিক)',
  signin_email: 'সাইন-ইন করার জন্য ইমেল',
  signin_card: 'সাইন-ইন এবং পাসওয়ার্ড',
  email_hint: 'সাইন ইন করতে আপনার পাসওয়ার্ডের সাথে ব্যবহার করা হয়। শুধুমাত্র পাসওয়ার্ড দিয়ে সাইন ইন করতে এটি ফাঁকা রাখুন।',
  email_required_hint: 'আপনি এই ইমেল এবং নিচের পাসওয়ার্ড দিয়ে সাইন ইন করবেন।',
  email_hint_req: 'আবশ্যক। আপনি এই ইমেল এবং আপনার পাসওয়ার্ড দিয়ে সাইন ইন করবেন।',
  sub_number: 'সাবস্ক্রিপশন নম্বর',
  sub_expires: 'পর্যন্ত সক্রিয়',
  sub_plan: 'প্ল্যান',
  sub_active: 'সক্রিয়',
  sub_ended: 'মেয়াদোত্তীর্ণ',
  sub_days_left: '{n} দিন বাকি',
  sub_day_left: '১ দিন বাকি',
  sub_none: 'কোনও মেয়াদ শেষ হওয়ার তারিখ নেই',
  contact_title: 'সেলস এবং সহায়তা',
  contact_note: 'ERP ক্রয় বা অ্যাপে সহায়তার জন্য।',
  simplified: 'সরলীকৃত ট্যাক্স চালান',
  simplified_en: 'সরলীকৃত ট্যাক্স চালান',
  print: 'প্রিন্ট করুন',
  close: 'বন্ধ করুন',
  back: 'পিছনে যান',
  vat_missing_warn: 'QR কোডকে বৈধ করতে সেটিংস-এ ভ্যাট নম্বর যোগ করুন।',
  required: 'এই ফিল্ডটি আবশ্যক',
  saved: 'সেভ করা হয়েছে',
  hash: 'চেইন হ্যাশ',
  settings_intro: 'এক জায়গায় আপনার ব্যবসা, দোকান, ট্যাক্স, রসিদ এবং নিরাপত্তা সংক্রান্ত সেটিংস ম্যানেজ করুন।',
  settings_group_business: 'ব্যবসায়িক প্রোফাইল',
  settings_group_business_hint: 'ইনভয়েস এবং রিপোর্টে দেখানো পরিচয় এবং ঠিকানা।',
  settings_group_store: 'স্টোর, বিক্রয় ও ট্যাক্স',
  settings_group_store_hint: 'যোগাযোগের বিশদ বিবরণ, মুদ্রা, বিক্রির আচরণ এবং ট্যাক্স সেটিংস।',
  settings_group_receipt: 'রসিদ ও প্রিন্টিং',
  settings_group_receipt_hint: 'রসিদের ডিজাইন করুন, এর ভাষা এবং কাগজের সাইজ বেছে নিন এবং সেভ করার আগে প্রিভিউ করুন।',
  settings_group_system: 'ডেটা ও নিরাপত্তা',
  settings_group_system_hint: 'ব্যাকআপ এবং পাসওয়ার্ড।',
  business_identity: 'ব্যবসায়িক পরিচয়',
  business_address: 'ব্যবসায়ের ঠিকানা',
  invoice_numbering: 'চালানের নম্বর দেওয়া',
  store_contact: 'যোগাযোগের বিবরণ',
  currency_precision: 'মুদ্রা ও নির্ভুলতা',
  tax_settings: 'ট্যাক্স',
  sales_behavior: 'বিক্রয় আচরণ',
  receipt_layout: 'লেআউট ও কাগজ',
  receipt_content: 'রসিদের টেক্সট',
  receipt_details: 'রসিদে দেখানো বিবরণ',
  receipt_tax: 'ট্যাক্স ও আইনি বিবরণ',
  receipt_output: 'পেমেন্ট ও প্রিন্ট করা',
  preview_language: 'প্রিভিউ ভাষা',
  barcode_optional_hint: 'QR কোড সবসময় অন্তর্ভুক্ত থাকে। বারকোডটি ঐচ্ছিক এবং প্রয়োজনে এটি চালু করা যেতে পারে।',
  receipt_phone: 'রসিদের ফোন নম্বর',
  receipt_phone_hint: 'স্টোরের ফোন বা ব্যবসায়িক নম্বর ব্যবহার করতে এটি খালি রাখুন।',
  quick_discount: 'দ্রুত ছাড়',
  quick_actions: 'দ্রুত অ্যাকশনগুলি',
  quick_actions_hint: 'একটি স্ক্রিন বা অ্যাকশনের জন্য সার্চ করুন, তারপর Enter চাপুন।',
  quick_actions_empty: 'কোনও ফলাফল নেই',
  pos_f2_charge: 'অর্ডার চার্জ করুন',
  pos_f2_print: 'শেষ রসিদটি প্রিন্ট করুন',
  pos_f2_hint: 'অর্ডারের জন্য চার্জ করুন এবং রসিদ প্রিন্ট করুন',
  sale_completed: 'বিক্রয় সম্পন্ন হয়েছে। রসিদ প্রিন্ট করতে F5 চাপুন।',
  receipt_language: 'রসিদের ভাষা',
  lang_auto: 'অ্যাপের ভাষা অনুসরণ করুন',
  cashier_pos: 'কর্মচারীর নামের অবস্থান',
  pos_center: 'মাঝখানে',
  pos_left: 'বাঁ দিকে',
  pos_right: 'ডানদিকে',
  zatca_title: 'ই-ইনভয়েসিং: ZATCA ফেজ 2',
  zatca_env: 'পরিবেশ',
  zatca_env_sandbox: 'স্যান্ডবক্স (ডেভেলপার পোর্টাল)',
  zatca_env_simulation: 'সিমুলেশন (ফাতুরা)',
  zatca_env_production: 'উৎপাদন (ফাতুরা)',
  zatca_serial: 'ডিভাইসের সিরিয়াল নম্বর',
  zatca_unit: 'ডিভাইসের নাম',
  zatca_branch: 'শাখা',
  zatca_location: 'নিবন্ধিত ঠিকানা',
  zatca_industry: 'শিল্প',
  zatca_prepare: 'ডিভাইস প্রস্তুত করুন',
  zatca_prepared: 'ডিভাইস প্রস্তুত করা হয়েছে',
  zatca_otp: 'পেয়ারিং কোড (OTP)',
  zatca_onboard: 'ডিভাইস পেয়ার করুন',
  zatca_checks: 'নমুনা চালানগুলি পরীক্ষা করুন',
  zatca_prod: 'লাইভ হয়ে যান',
  zatca_active: 'সক্রিয়: প্রতিটি চালান স্বয়ংক্রিয়ভাবে স্বাক্ষর করা হয় এবং রিপোর্ট করা হয়',
  zatca_pending: 'রিপোর্টিংয়ের জন্য মুলতুবি থাকা চালানগুলি',
  zatca_retry: 'বকেয়া চালানগুলি আবার পাঠান',
  zatca_icv: 'স্বাক্ষরিত চালানসমূহ',
  zatca_cert_exp: 'সার্টিফিকেটের মেয়াদ শেষ হচ্ছে',
  zatca_download_xml: 'চালানের ফাইল (XML)',
  zatca_sandbox_vat: 'স্যান্ডবক্সের জন্য ভ্যাট 399999999900003 প্রয়োজন (উপরের স্টোর কার্ডে এটি সেট করুন, তারপর আবার প্রস্তুত করুন)।',
  zatca_otp_hint: 'কোডটি ফাতুরা (Fatoora) পোর্টালে তৈরি করা হয় (1 ঘন্টার জন্য বৈধ)।',
  zatca_step: 'ধাপ',
  zatca_reported: 'রিপোর্ট করা হয়েছে',
  zatca_csid_ok: 'ডিভাইস পেয়ার করা হয়েছে',
  zatca_checked_ok: 'চেকগুলি সফল হয়েছে',
  zatca_s1: 'ডিভাইস প্রস্তুত করুন',
  zatca_s2: 'পেয়ারিং কোড লিখুন',
  zatca_s3: 'নমুনা পরীক্ষা',
  zatca_s4: 'লাইভ হয়ে যান',
  zatca_advanced: 'অ্যাডভান্সড সেটিংস',
  zatca_prod_hint: 'লাইভ হওয়ার পরে, প্রতিটি চালান স্বয়ংক্রিয়ভাবে স্বাক্ষর করা হয় এবং ZATCA-কে রিপোর্ট করা হয়।',
});
Object.assign(T.ur, {
  app: 'SnS POS',
  dashboard: 'ڈیش بورڈ',
  pos: 'فروخت کریں',
  inventory: 'پراڈکٹس',
  sales: 'سیلز',
  reports: 'رپورٹس',
  settings: 'ترتیبات',
  logout: 'سائن آؤٹ کریں',
  lang: 'العربية',
  search: 'پراڈکٹس تلاش کریں...',
  all: 'تمام',
  add_cart: 'شامل کریں',
  out: 'ختم',
  low: 'کم',
  set_price: 'قیمت طے کریں',
  no_results: 'کوئی مماثل پروڈکٹس نہیں ہیں۔',
  cart: 'موجودہ آرڈر',
  empty_cart: 'کارٹ خالی ہے۔ اسے شامل کرنے کے لیے کسی پروڈکٹ پر ٹیپ کریں۔',
  discount: 'ڈسکاؤنٹ (SAR)',
  payment: 'ادائیگی',
  cashier: 'کیشئر',
  cash: 'نقدی',
  card: 'کارڈ',
  mada: 'Mada',
  other: 'دیگر',
  subtotal: 'جزوی میزان',
  discount_l: 'رعایت',
  net: 'VAT سے قبل خالص رقم',
  vat: 'VAT 15%',
  total: 'کل واجب الادا رقم',
  checkout: 'چیک آؤٹ',
  clear: 'صاف کریں',
  name_ar: 'عربی نام',
  name_en: 'انگریزی نام',
  category: 'زمرہ',
  barcode: 'بار کوڈ',
  import_csv: 'CSV / TSV درآمد کریں',
  export_csv: 'CSV ایکسپورٹ کریں',
  data_tools: 'بیک اپ اور ڈیٹا',
  backup: 'بیک اپ ڈاؤن لوڈ کریں',
  backup_hint: 'پراڈکٹس، سیلز اور اسٹور کی سیٹنگز والی ایک JSON فائل۔',
  restore: 'فائل سے بحال کریں',
  restore_hint: 'اس ایپ کی جانب سے بنائی گئی کوئی بیک اپ فائل منتخب کریں۔',
  restore_title: 'بیک اپ بحال کریں',
  restore_warn: 'بحال کرنے سے موجودہ پروڈکٹس، سیلز اور سیٹنگز کی جگہ فائل کے مواد سے بدل جاتی ہے۔ اسے واپس نہیں کیا جا سکتا۔',
  req_title: 'کیا آپ کو یقین ہے؟',
  req_body: 'ڈیٹا کو براہ راست حذف یا ری سیٹ نہیں کیا جا سکتا۔ ایڈمنسٹریٹر کو ایک درخواست بھیجی جائے گی اور حذف کرنا صرف اسی صورت میں ہوگا جب وہ اسے منظور کر لیں۔',
  req_submit: 'درخواست جمع کروائیں',
  req_sent: 'درخواست ایڈمنسٹریٹر کو بھیج دی گئی ہے',
  req_reset: 'اکاؤنٹ کو ری سیٹ کرنے کی درخواست کریں',
  req_reset_hint: 'آپ خود اپنے اکاؤنٹ کا ڈیٹا حذف نہیں کر سکتے۔ درخواست جمع کروائیں اور منتظم اس کا جائزہ لے گا۔',
  req_reset_label: 'اکاؤنٹ کا تمام ڈیٹا ری سیٹ کریں',
  req_delete_label: 'حذف کریں',
  restore_do: 'بحال کریں',
  restore_done: 'بیک اپ بحال کر دیا گیا',
  restore_bad: 'یہ فائل ایک درست بیک اپ نہیں ہے۔',
  onboard_title: 'کاروباری تفصیلات',
  onboard_sub: 'یہ تفصیلات آپ کی انوائسز اور رسیدوں پر ظاہر ہوتی ہیں۔ آپ انہیں کسی بھی وقت سیٹنگز میں تبدیل کر سکتے ہیں۔',
  onboard_business: 'کاروباری تفصیلات',
  onboard_team: 'آپ کی ٹیم',
  onboard_team_q: 'کیا آپ کے ساتھ کوئی ملازمین کام کرتے ہیں؟',
  onboard_team_no: 'نہیں، صرف میں ہی ہوں',
  onboard_team_yes: 'ہاں، میرے ملازمین ہیں',
  onboard_add: 'ملازم شامل کریں',
  onboard_finish: 'محفوظ کریں اور جاری رکھیں',
  onboard_saving: 'محفوظ ہو رہا ہے...',
  onboard_required: 'کاروباری نام درکار ہے۔',
  onboard_emp_name: 'ملازم کا نام',
  onboard_role: 'کردار',
  onboard_access: 'رسائی حاصل کر سکتا ہے',
  onboard_remove: 'ہٹائیں',
  onboard_currency: 'کرنسی',
  onboard_vat_rate: 'VAT کی شرح',
  onboard_keep_one: 'فہرست میں کم از کم ایک ملازم کو رکھیں۔',
  onboard_done: 'کاروباری تفصیلات محفوظ ہو گئیں',
  about_tagline: 'ہر سیل، واضح طور پر منظم۔',
  import_hint: 'یہ CSV یا TSV فائل درست نہیں لگتی۔ یقینی بنائیں کہ اس میں کم از کم ایک پروڈکٹ کے نام کا کالم ہو۔',
  unit: 'یونٹ',
  cost: 'لاگت کی قیمت',
  expiry: 'میعاد ختم ہونے کی تاریخ',
  stop_sale: 'فروخت بند کریں',
  notes: 'نوٹ',
  discount_pct: 'رعایت %',
  tax_pct: 'VAT %',
  product_card: 'پراڈکٹ کارڈ',
  price_list: 'قیمتوں کی فہرست',
  print_inventory: 'A4 پرنٹ کریں',
  search_by: 'اس میں تلاش کریں',
  search_all: 'تمام',
  search_barcode: 'بار کوڈ',
  search_name: 'نام',
  sort: 'ترتیب دیں',
  sort_name: 'نام',
  sort_category: 'گروپ',
  sort_stock: 'مقدار',
  sort_expiry: 'میعاد ختم ہونے کی تاریخ',
  clear_filters: 'سب دیکھیں',
  total_products: 'پراڈکٹس',
  total_stock: 'کل مقدار',
  retail_value: 'پرچون قیمت',
  cost_value: 'لاگت کی قدر',
  low_stock_count: 'کم اسٹاک',
  sample_catalog: 'نمونہ مصنوعات لوڈ کریں',
  sample_hint: 'ابھی تک کوئی پروڈکٹ نہیں ہے۔ اسے آزمانے کے لیے ایک نمونہ کیٹلاگ لوڈ کریں۔',
  margin: 'مارجن',
  no_expiry: 'کوئی میعاد ختم ہونے کی تاریخ نہیں ہے',
  stop_sale_on: 'روک دیا گیا',
  branch_settings: 'برانچ اور اسٹور کی سیٹنگز',
  phone: 'فون نمبر',
  email: 'ای میل',
  currency_name: 'کرنسی کا نام',
  decimal_currency: 'کرنسی کے اعشاریہ ہندسے',
  decimal_quantity: 'مقدار کے اعشاریے',
  allow_negative: 'اسٹاک ختم ہونے پر فروخت کی اجازت دیں اور منفی اسٹاک کی اجازت دیں',
  expiry_alert: 'سیلز اسکرین کھولتے وقت میعاد ختم ہونے کے انتباہات دکھائیں',
  allow_loss: 'لاگت کی قیمت سے کم پر فروخت کی اجازت دیں',
  show_profit: 'سیلز کی رپورٹس میں منافع دکھائیں',
  merge_returns: 'ریٹرن انوائس کی نمبرنگ کو سیلز کے ساتھ ضم کریں',
  price: 'قیمت (SAR)',
  stock: 'اسٹاک',
  low_stock: 'کم اسٹاک',
  active: 'فعال',
  add_product: 'نئی پروڈکٹ',
  edit: 'ترمیم کریں',
  del: 'حذف کریں',
  save: 'محفوظ کریں',
  cancel: 'منسوخ کریں',
  add: 'شامل کریں',
  minus: 'ہٹائیں',
  set_stock: 'اسٹاک سیٹ کریں',
  archived: 'آرکائیو شدہ',
  from: 'سے',
  to: 'تک',
  apply: 'لاگو کریں',
  show: 'دیکھیں',
  number: 'انوائس',
  time: 'وقت',
  status: 'اسٹیٹس',
  view_r: 'دیکھیں',
  completed: 'مکمل شدہ',
  voided: 'منسوخ شدہ',
  void: 'انوائس منسوخ کریں',
  confirm_void: 'اس انوائس کو منسوخ کیا جائے؟ اسٹاک بحال کر دیا جائے گا۔',
  refunded: 'ریفنڈ کر دیا گیا',
  partial_refund: 'جزوی طور پر ریفنڈ کیا گیا',
  name_required_hint: 'نام عربی یا انگریزی میں درج کریں۔',
  sales_count: 'انوائسز',
  gross_t: 'مجموعی',
  vat_t: 'VAT',
  net_t: 'خالص',
  avg_t: 'اوسط ٹکٹ',
  by_payment: 'ادائیگی کے لحاظ سے',
  top_products: 'بہترین پروڈکٹس',
  low_stock_alerts: 'کم اسٹاک کے الرٹس',
  no_alerts: 'کوئی الرٹس نہیں ہیں۔',
  start_selling: 'فروخت کرنا شروع کریں',
  qty: 'مقدار',
  seller_name: 'کاروباری نام',
  vat_no: 'VAT نمبر',
  address: 'پتہ',
  street_name: 'گلی کا نام',
  building_no: 'عمارت کا نمبر',
  district: 'ضلع',
  city: 'شہر',
  postal: 'پوسٹل کوڈ',
  prefix: 'انوائس کا سابقہ',
  receipt_design: 'رسید کا ڈیزائن',
  header_ar: 'ہیڈر (عربی)',
  header_en: 'ہیڈر (انگریزی)',
  footer_ar: 'فوٹر (عربی)',
  footer_en: 'فوٹر (انگریزی)',
  show_logo: 'اسٹور کا لوگو دکھائیں',
  width: 'کاغذ کی چوڑائی',
  font: 'فونٹ کا سائز',
  store_logo: 'اسٹور کا لوگو',
  logo_hint: 'PNG، JPG یا WebP، 100 KB تک۔ صرف اسی براؤزر میں محفوظ کیا جاتا ہے اور آپ کے محفوظ کرنے پر لاگو ہوتا ہے۔',
  remove_logo: 'لوگو ہٹائیں',
  logo_type: 'PNG، JPG یا WebP تصویر استعمال کریں۔',
  logo_size: 'لوگو کا سائز 100 KB یا اس سے چھوٹا ہونا چاہیے۔',
  receipt_lang: 'رسید کی زبان',
  auto_lang: 'ایپ کی زبان فالو کریں',
  show_hijri: 'ہجری تاریخ دکھائیں',
  show_vat_lines: 'فی آئٹم VAT کی تفصیل',
  auto_print: 'چیک آؤٹ کے بعد رسید کو خود بخود پرنٹ کریں',
  preview: 'پیش منظر',
  password: 'پاس ورڈ',
  current_pass: 'موجودہ پاس ورڈ',
  new_pass: 'نیا پاس ورڈ',
  change_pass: 'پاس ورڈ تبدیل کریں',
  setup_title: 'اپنا اکاؤنٹ بنائیں',
  setup_sub: 'پہلا استعمال۔ مینیجر کا سائن ان بنائیں ۔',
  login_title: 'سائن ان کریں',
  login_sub: 'جاری رکھنے کے لیے سائن ان کریں۔',
  login_ident: 'ای میل یا ملازم کا نام',
  password_or_pin: 'پاس ورڈ یا PIN',
  login_hint: 'ملازمین: آپ کا نام اور PIN۔ مینیجر: آپ کا ای میل اور پاس ورڈ، یا اگر کوئی ای میل سیٹ نہیں ہے تو صرف پاس ورڈ۔',
  email_optional: 'ای میل (اختیاری)',
  signin_email: 'سائن ان کے لیے ای میل',
  signin_card: 'سائن ان اور پاس ورڈ',
  email_hint: 'سائن ان کرنے کے لیے آپ کے پاس ورڈ کے ساتھ استعمال ہوتا ہے۔ صرف پاس ورڈ کے ساتھ سائن ان کرنے کے لیے خالی چھوڑ دیں۔',
  email_required_hint: 'آپ اس ای میل اور ذیل میں دیے گئے پاس ورڈ کے ساتھ سائن ان کریں گے۔',
  email_hint_req: 'درکار ہے۔ آپ اس ای میل اور اپنے پاس ورڈ کے ساتھ سائن ان کرتے ہیں۔',
  sub_number: 'سبسکرپشن نمبر',
  sub_expires: 'اس تاریخ تک فعال ہے',
  sub_plan: 'پلان',
  sub_active: 'فعال',
  sub_ended: 'میعاد ختم ہو گئی ہے',
  sub_days_left: '{n} دن باقی ہیں',
  sub_day_left: '1 دن باقی ہے',
  sub_none: 'کوئی تاریخِ معیاد نہیں ہے',
  contact_title: 'سیلز اور سپورٹ',
  contact_note: 'ERP خریداریوں یا ایپ میں مدد کے لیے۔',
  simplified: 'فاتورة ضريبية مبسطة',
  simplified_en: 'سادہ ٹیکس انوائس',
  print: 'پرنٹ کریں',
  close: 'بند کریں',
  back: 'واپس جائیں',
  vat_missing_warn: 'QR کو درست بنانے کے لیے سیٹنگز میں VAT نمبر شامل کریں۔',
  required: 'یہ خانہ لازمی ہے',
  saved: 'محفوظ کیا گیا',
  hash: 'چین ہیش',
  settings_intro: 'اپنے کاروبار، اسٹور، ٹیکس، رسید اور سیکورٹی کی سیٹنگز کا نظم ایک ہی جگہ سے کریں۔',
  settings_group_business: 'کاروباری پروفائل',
  settings_group_business_hint: 'انوائسز اور رپورٹس پر دکھایا جانے والا شناختی نام اور پتہ۔',
  settings_group_store: 'اسٹور، سیلز اور ٹیکس',
  settings_group_store_hint: 'رابطے کی تفصیلات، کرنسی، سیلز کا رویہ اور ٹیکس کی سیٹنگز۔',
  settings_group_receipt: 'رسید اور پرنٹنگ',
  settings_group_receipt_hint: 'رسید ڈیزائن کریں، اس کی زبان اور کاغذ کا سائز منتخب کریں اور محفوظ کرنے سے پہلے پیش منظر دیکھیں۔',
  settings_group_system: 'ڈیٹا اور سیکیورٹی',
  settings_group_system_hint: 'بیک اپ اور پاس ورڈ۔',
  business_identity: 'کاروباری شناخت',
  business_address: 'کاروباری پتہ',
  invoice_numbering: 'انوائس کی نمبرنگ',
  store_contact: 'رابطے کی تفصیلات',
  currency_precision: 'کرنسی اور درستگی',
  tax_settings: 'ٹیکس',
  sales_behavior: 'فروخت کا رویہ',
  receipt_layout: 'لی آؤٹ اور کاغذ',
  receipt_content: 'رسید کا متن',
  receipt_details: 'رسید پر دکھائے گئے تفصیلات',
  receipt_tax: 'ٹیکس اور قانونی تفصیلات',
  receipt_output: 'ادائیگی اور پرنٹنگ',
  preview_language: 'پیش منظر کی زبان',
  barcode_optional_hint: 'QR کوڈ ہمیشہ شامل ہوتا ہے۔ بار کوڈ اختیاری ہے اور ضرورت پڑنے پر اسے فعال کیا جا سکتا ہے۔',
  receipt_phone: 'رسید کا فون نمبر',
  receipt_phone_hint: 'اسٹور کا فون یا کاروباری نمبر استعمال کرنے کے لیے خالی چھوڑ دیں۔',
  quick_discount: 'فوری رعایت',
  quick_actions: 'فوری کارروائیاں',
  quick_actions_hint: 'کسی اسکرین یا کارروائی کو تلاش کریں، پھر Enter دبائیں۔',
  quick_actions_empty: 'کوئی نتیجہ نہیں ملا',
  pos_f2_charge: 'آرڈر چارج کریں',
  pos_f2_print: 'آخری رسید پرنٹ کریں',
  pos_f2_hint: 'آرڈر چارج کریں اور رسید پرنٹ کریں',
  sale_completed: 'فروخت مکمل ہوئی۔ رسید پرنٹ کرنے کے لیے F5 دبائیں۔',
  receipt_language: 'رسید کی زبان',
  lang_auto: 'ایپ کی زبان فالو کریں',
  cashier_pos: 'ملازم کے نام کی پوزیشن',
  pos_center: 'درمیان میں',
  pos_left: 'بائیں',
  pos_right: 'دائیں',
  zatca_title: 'ای-انوائسنگ: ZATCA مرحلہ 2',
  zatca_env: 'ماحول',
  zatca_env_sandbox: 'سینڈ باکس (ڈیولپر پورٹل)',
  zatca_env_simulation: 'سِمولیشن (فٹُورہ)',
  zatca_env_production: 'پیداوار (فاتورہ)',
  zatca_serial: 'ڈیوائس کا سیریل نمبر',
  zatca_unit: 'ڈیوائس کا نام',
  zatca_branch: 'برانچ',
  zatca_location: 'رجسٹرڈ پتہ',
  zatca_industry: 'صنعت',
  zatca_prepare: 'ڈیوائس تیار کریں',
  zatca_prepared: 'ڈیوائس تیار ہے',
  zatca_otp: 'پیئرنگ کوڈ (OTP)',
  zatca_onboard: 'ڈیوائس کو جوڑیں',
  zatca_checks: 'نمونے کے انوائسز چیک کریں',
  zatca_prod: 'لائیو ہو جائیں',
  zatca_active: 'فعال: ہر انوائس پر خود بخود دستخط کیے جاتے ہیں اور اس کی رپورٹ کی جاتی ہے',
  zatca_pending: 'رپورٹنگ کے منتظر انوائسز',
  zatca_retry: 'زیر التواء رسیدیں دوبارہ بھیجیں',
  zatca_icv: 'دستخط شدہ انوائسز',
  zatca_cert_exp: 'سرٹیفکیٹ کی میعاد ختم ہو رہی ہے',
  zatca_download_xml: 'انوائس فائل (XML)',
  zatca_sandbox_vat: 'سینڈ باکس کے لیے VAT 399999999900003 درکار ہے (اسے اوپر دیے گئے اسٹور کارڈ میں سیٹ کریں، پھر دوبارہ تیار کریں)۔',
  zatca_otp_hint: 'یہ کوڈ Fatoora پورٹل پر جنریٹ کیا جاتا ہے (1 گھنٹے کے لیے درست)۔',
  zatca_step: 'مرحلہ',
  zatca_reported: 'رپورٹ کیا گیا',
  zatca_csid_ok: 'ڈیوائس جوڑی گئی',
  zatca_checked_ok: 'چیکز پاس ہو گئے',
  zatca_s1: 'ڈیوائس تیار کریں',
  zatca_s2: 'جوڑنے کا کوڈ درج کریں',
  zatca_s3: 'نمونے کی جانچیں',
  zatca_s4: 'لائیو ہو جائیں',
  zatca_advanced: 'اعلی درجے کی سیٹنگز',
  zatca_prod_hint: 'لائیو ہونے کے بعد ہر انوائس پر دستخط کیے جاتے ہیں اور خود بخود ZATCA کو رپورٹ کیے جاتے ہیں۔',
});

// Additional interface strings for the business management sections.
Object.assign(T.ar, {
  date: 'التاريخ', hijri: 'التاريخ الهجري', branch: 'الفرع', unit_price: 'سعر الوحدة',
  receipt_items_total: 'إجمالي المنتجات', receipt_subtotal: 'الصافي قبل الضريبة', receipt_vat: 'ضريبة القيمة المضافة', receipt_total: 'الإجمالي شامل الضريبة',
  barcode_mode: 'وضع الباركود', barcode_hint: 'امسح الباركود لإضافته إلى السلة', barcode_not_found: 'لا يوجد منتج بهذا الباركود',
  generate_barcode: 'توليد باركود', more_details: 'تفاصيل إضافية', apply_vat: 'تطبيق ضريبة القيمة المضافة 15%', variant: 'المتغير',
  nav_sales_group: 'البيع', nav_stock_group: 'المخزون', nav_money_group: 'المالية', nav_admin_group: 'الإدارة', nav_menu: 'القائمة',
  vat_enabled_label: 'تفعيل ضريبة القيمة المضافة', vat_disabled_note: 'ضريبة القيمة المضافة معطلة من الإعدادات، ولن تُحسب على هذا المنتج.',
  barcode_input: 'امسح أو أدخل الباركود',
  price_includes_vat: 'السعر المدخل يشمل ضريبة القيمة المضافة.', price_excludes_vat: 'السعر المدخل قبل الضريبة، وسيُضاف 15% تلقائياً.',
  vat_price_mode: 'طريقة إدخال الأسعار', vat_included_label: 'الأسعار تشمل ضريبة القيمة المضافة',
  dashboard: 'لوحة التحكم', sales: 'المبيعات', products: 'المنتجات', inventory: 'المنتجات والمخزون',
  customers: 'العملاء', suppliers: 'الموردون', purchases: 'المشتريات', expenses: 'المصروفات',
  cash_register: 'الصندوق', employees: 'الموظفون', branches: 'الفروع', more: 'المزيد', reports: 'التقارير',
  today_sales: 'مبيعات اليوم', transactions: 'عدد الفواتير', returns_t: 'المرتجعات', net_sales: 'صافي المبيعات', gross_sales: 'المبيعات قبل الاسترجاع', net_after_returns: 'الصافي بعد الاسترجاع',
  net_profit: 'صافي الربح', refunded_t: 'مسترد', refund_account: 'على الحساب',
  expenses_t: 'المصروفات', gross_profit: 'الربح الإجمالي', cash_t: 'النقد', card_t: 'البطاقات',
  outstanding: 'أرصدة العملاء', low_stock_items: 'أصناف قليلة', expiring: 'قريبة الانتهاء', recent: 'أحدث الفواتير',
  register_status: 'حالة الصندوق', open_register: 'فتح الصندوق', close_register: 'إغلاق الصندوق',
  withdraw: 'سحب نقدي', deposit: 'إيداع نقدي', opening: 'الرصيد الافتتاحي', counted: 'النقد المعدود',
  expected: 'الرصيد المتوقع', difference: 'الفرق', session: 'الجلسة', register: 'الصندوق', opened: 'الفتح',
  closed: 'الإغلاق', reopen: 'إعادة فتح', customer: 'العميل', walkin: 'عميل نقدي', add_customer: 'عميل جديد',
  search_customer: 'ابحث عن عميل...', balance: 'الرصيد', statement: 'الكشف', pay: 'تسديد', credit: 'آجل',
  split: 'دفع مقسم', remaining: 'المتبقي', split_rest_hint: 'المتبقي يُحسب تلقائياً على الدفع النقدي', fill_rest: 'تعبئة المتبقي', paid: 'المدفوع', change: 'الباقي', hold: 'تعليق', resume: 'استئناف',
  held_carts: 'الطلبات المعلقة', line_discount: 'خصم %', no_data: 'لا توجد بيانات.', loading: 'جارٍ التحميل...',
  reason: 'السبب', amount: 'المبلغ', method: 'الطريقة', date: 'التاريخ', name: 'الاسم',
  role: 'الدور', permissions: 'الصلاحيات', add_employee: 'موظف جديد', add_supplier: 'مورد جديد',
  add_purchase: 'فاتورة شراء', add_expense: 'مصروف جديد', new_branch: 'فرع جديد', pin: 'رمز الدخول',
  transfer: 'نقل مخزون', from_branch: 'من فرع', to_branch: 'إلى فرع', all_branches: 'كل الفروع',
  report_kind: 'نوع التقرير', export_excel: 'تصدير Excel', print_report: 'طباعة', summary: 'الملخص',
  credit_limit: 'حد الائتمان', tax_no: 'الرقم الضريبي', supplier: 'المورد', purchase_no: 'رقم الشراء',
  unpaid: 'غير مدفوع', partial: 'مدفوع جزئياً', paid_status: 'مدفوع', refund: 'استرجاع',
  refund_method: 'طريقة الاسترداد', return_items: 'أصناف الاسترجاع', sale_no: 'رقم الفاتورة',
  refund_hint: 'اختر الأصناف والكميات المرتجعة. يعود المخزون تلقائياً بعد الاسترجاع.',
  return_none: 'اختر صنفاً واحداً على الأقل للاسترجاع.',
  refund_qty: 'الكمية المرتجعة', refund_total: 'إجمالي الاسترجاع',
  closing_report: 'تقرير الإغلاق', sales_total: 'إجمالي المبيعات', cash_sales: 'مبيعات نقدية',
  card_sales: 'مبيعات بطاقة', cash_refunds: 'مرتجع نقدي', expected_cash: 'النقد المتوقع',
  counted_cash: 'النقد الفعلي', cash_diff: 'فرق الصندوق', receipt_designer: 'مصمم الإيصال',
  design_hint: 'عدّل الإيصال وشاهد المعاينة الحية ثم احفظ.', preview: 'معاينة', save_design: 'حفظ التصميم',
  reset_design: 'استعادة الافتراضي', test_print: 'طباعة تجريبية', sample_note: 'بيانات تجريبية للمعاينة',
  show_barcode: 'إظهار باركود رقم الفاتورة', printer_setup: 'إعداد الطابعة',
  printer_setup_hint: 'اختر الطابعة مرة واحدة من نافذة الطباعة في المتصفح. Chrome وEdge يتذكران عادة آخر طابعة لهذا الموقع، لكن لا يمكن لنظام نقاط البيع اختيار الطابعة تلقائياً لأن المتصفحات تمنع ذلك.',
  printer_setup_steps: 'في نافذة الطباعة اختر مقاس الورق {paper}، والهوامش {margins}، والمقياس 100%، وأغلق رؤوس وتذييلات المتصفح. للطباعة بدون نافذة يجب ضبط الطابعة كافتراضية على الكمبيوتر وفتح المتصفح بوضع الطباعة المباشرة.',
  no_margins: 'بلا', default_margins: 'الافتراضية',
  layout: 'التخطيط', logo_pos: 'موضع الشعار', align: 'المحاذاة', spacing: 'التباعد',
  show_cashier: 'إظهار الكاشير', show_customer: 'إظهار العميل', show_branch: 'إظهار الفرع',
  show_vat_no: 'إظهار الرقم الضريبي', show_crn: 'إظهار السجل التجاري', show_address: 'إظهار العنوان',
  show_phone: 'إظهار الهاتف', show_email: 'إظهار البريد', show_payment: 'إظهار طريقة الدفع', show_item_sku: 'إظهار رمز الصنف (SKU)',
  crn: 'السجل التجاري', branch_name: 'اسم الفرع', website: 'الموقع', thank_you: 'رسالة شكر',
  show_thank_you: 'إظهار رسالة الشكر', thank_you_pos: 'محاذاة رسالة الشكر',
  confirm_delete: 'هل تريد الحذف؟', archive: 'أرشفة', role_owner: 'المالك', role_admin: 'مدير النظام',
  role_manager: 'مدير', role_cashier: 'كاشير', role_inventory: 'مسؤول مخزون', role_accountant: 'محاسب',
  select_product: 'اختر منتجاً', add_line: 'إضافة سطر', remove: 'حذف', vat_total: 'ضريبة',
  quick_add: 'إضافة سريعة', scan_hint: 'امسح الباركود أو اكتبه ثم Enter', no_register: 'الصندوق مغلق. افتح الصندوق لبدء البيع.',
  customer_required: 'اختر عميلاً للبيع الآجل.', short_payment: 'المبلغ المدفوع أقل من الإجمالي.',
  session_closed: 'مغلق', session_open: 'مفتوح', print_closing: 'طباعة تقرير الإغلاق', view: 'عرض',
  product: 'المنتج', unit_price: 'سعر الوحدة', line_total: 'الإجمالي', status: 'الحالة',
  wholesale: 'سعر الجملة', description: 'الوصف',
  pos_draft: 'مسودة طلب', pos_new_invoice: 'فاتورة جديدة', pos_auto_number: 'تُحدد عند الحفظ', pos_invoice_type: 'نوع الفاتورة',
  pos_simplified_invoice: 'فاتورة ضريبية مبسطة', pos_items: 'الأصناف', pos_payable: 'الإجمالي المستحق',
  pos_hide_menu: 'إخفاء القائمة', pos_show_menu: 'إظهار القائمة', pos_scan: 'امسح الباركود', pos_product_search: 'ابحث عن منتج...',
  pos_grid: 'شبكة', pos_list: 'قائمة', pos_filters: 'بحث متقدم', pos_quick_add: 'إضافة سريعة',
  pos_stock_filter: 'المخزون', pos_all_stock: 'كل المخزون', pos_in_stock: 'متوفر', pos_low_stock: 'قليل',
  pos_out_stock: 'نفد', pos_sort_by: 'الترتيب', pos_sort_name: 'الاسم', pos_sort_price: 'السعر', pos_sort_stock: 'المخزون',
  pos_invoice_items: 'أصناف الفاتورة', pos_empty: 'أضف منتجاً من القائمة أو امسح الباركود لبدء الفاتورة.',
  pos_note: 'ملاحظة', pos_add_note: 'إضافة ملاحظة', pos_col_product: 'المنتج', pos_col_barcode: 'الباركود',
  pos_col_unit: 'الوحدة', pos_col_total: 'الإجمالي', pos_col_disc: 'خصم %', pos_col_disc_amt: 'مبلغ الخصم', pos_price_discount: 'السعر / الخصم',
  pos_col_vat: 'ضريبة %', pos_col_vat_amt: 'مبلغ الضريبة', pos_col_net: 'الصافي', pos_col_note: 'ملاحظات',
  pos_more: 'تفاصيل الفاتورة', pos_showing: 'عرض', pos_load_more: 'عرض المزيد', pos_more_options: 'خيارات أخرى', pos_invoice_discount: 'خصم الفاتورة', pos_invoice_note: 'ملاحظة الفاتورة',
  pos_hold_new: 'حفظ وبدء جديد', pos_pending: 'الفواتير المعلقة', pos_print_order: 'طباعة الإيصال',
  pos_previous: 'فواتير سابقة', pos_cash_fund: 'إدارة الصندوق', pos_shortcuts: 'الاختصارات',
  pos_close_screen: 'إغلاق شاشة البيع', pos_select_all: 'تحديد الكل', pos_selected: 'محدد',
  pos_multi_edit: 'تعديل جماعي', pos_remove_selected: 'حذف المحدد',
  pos_clear_confirm: 'هل تريد تفريغ الفاتورة الحالية؟',
  pos_resume_replaces: 'سيتم حفظ الفاتورة الحالية كمعلقة ثم استئناف الفاتورة المختارة.',
  pos_held_search: 'ابحث في الفواتير المعلقة...', pos_held_created: 'وقت الإنشاء', pos_held_by: 'أنشأها',
  pos_held_contents: 'المحتويات', pos_nav_hint: 'التنقل بين النتائج والأسطر', pos_held_delete_confirm: 'هل تريد حذف الفاتورة المعلقة؟',
  pos_no_held: 'لا توجد فواتير معلقة.', pos_register_open: 'الصندوق مفتوح', pos_register_closed: 'الصندوق مغلق',
  pos_open_register: 'فتح الصندوق', pos_cash_moves: 'حركات الصندوق', pos_no_cash_access: 'لا تملك صلاحية عرض الصندوق.',
  pos_shortcut_ref: 'مرجع الاختصارات', pos_shortcut_action: 'الإجراء', pos_shortcut_key: 'الاختصار',
  pos_edit_qty: 'تعديل الكمية', pos_edit_price: 'تعديل السعر', pos_prev_invoices: 'الفواتير السابقة',
  pos_permission_price: 'لا تملك صلاحية تعديل الأسعار.', pos_permission_discount: 'لا تملك صلاحية الخصم.',
  pos_select_item_first: 'اختر صنفاً من الفاتورة أولاً.', pos_checkout_hint: 'إتمام البيع',
});
Object.assign(T.en, {
  date: 'Date', hijri: 'Hijri date', branch: 'Branch', unit_price: 'Unit price',
  receipt_items_total: 'Items total', receipt_subtotal: 'Subtotal before VAT', receipt_vat: 'VAT amount', receipt_total: 'Total incl. VAT',
  barcode_mode: 'Barcode mode', barcode_hint: 'Scan a barcode to add it to the cart', barcode_not_found: 'No product with this barcode',
  generate_barcode: 'Generate barcode', more_details: 'More details', apply_vat: 'Apply 15% VAT', variant: 'Variant',
  nav_sales_group: 'Sales', nav_stock_group: 'Inventory', nav_money_group: 'Finance', nav_admin_group: 'Administration', nav_menu: 'Menu',
  vat_enabled_label: 'Enable VAT', vat_disabled_note: 'VAT is turned off in settings, so it will not be calculated for this product.',
  barcode_input: 'Scan or enter barcode',
  price_includes_vat: 'The entered price includes VAT.', price_excludes_vat: 'The entered price excludes VAT; 15% will be added automatically.',
  vat_price_mode: 'Price entry mode', vat_included_label: 'Prices include VAT',
  dashboard: 'Dashboard', sales: 'Sales', products: 'Products', inventory: 'Products and inventory',
  customers: 'Customers', suppliers: 'Suppliers', purchases: 'Purchases', expenses: 'Expenses',
  cash_register: 'Cash register', employees: 'Employees', branches: 'Branches', more: 'More', reports: 'Reports',
  today_sales: "Today's sales", transactions: 'Transactions', returns_t: 'Returns', net_sales: 'Net sales', gross_sales: 'Gross sales', net_after_returns: 'Net after returns',
  net_profit: 'Net profit', refunded_t: 'Refunded', refund_account: 'on account',
  expenses_t: 'Expenses', gross_profit: 'Gross profit', cash_t: 'Cash', card_t: 'Cards',
  outstanding: 'Customer balances', low_stock_items: 'Low stock', expiring: 'Expiring soon', recent: 'Recent sales',
  register_status: 'Register status', open_register: 'Open register', close_register: 'Close register',
  withdraw: 'Cash withdrawal', deposit: 'Cash deposit', opening: 'Opening balance', counted: 'Counted cash',
  expected: 'Expected cash', difference: 'Difference', session: 'Session', register: 'Register', opened: 'Opened',
  closed: 'Closed', reopen: 'Reopen', customer: 'Customer', walkin: 'Walk-in customer', add_customer: 'New customer',
  search_customer: 'Search customers...', balance: 'Balance', statement: 'Statement', pay: 'Take payment', credit: 'On account',
  split: 'Split payment', remaining: 'Remaining', split_rest_hint: 'Any remainder is charged to cash automatically', fill_rest: 'Fill remainder', paid: 'Paid', change: 'Change', hold: 'Hold', resume: 'Resume',
  held_carts: 'Held transactions', line_discount: 'Discount %', no_data: 'No data yet.', loading: 'Loading...',
  reason: 'Reason', amount: 'Amount', method: 'Method', date: 'Date', name: 'Name',
  role: 'Role', permissions: 'Permissions', add_employee: 'New employee', add_supplier: 'New supplier',
  add_purchase: 'Purchase invoice', add_expense: 'New expense', new_branch: 'New branch', pin: 'PIN',
  transfer: 'Stock transfer', from_branch: 'From branch', to_branch: 'To branch', all_branches: 'All branches',
  report_kind: 'Report', export_excel: 'Export Excel', print_report: 'Print', summary: 'Summary',
  credit_limit: 'Credit limit', tax_no: 'VAT number', supplier: 'Supplier', purchase_no: 'Purchase no.',
  unpaid: 'Unpaid', partial: 'Partially paid', paid_status: 'Paid', refund: 'Refund',
  refund_method: 'Refund method', return_items: 'Return items', sale_no: 'Sale no.',
  refund_hint: 'Choose the items and quantities being returned. Stock is restored automatically.',
  return_none: 'Choose at least one item to return.',
  refund_qty: 'Refund qty', refund_total: 'Refund total',
  closing_report: 'Closing report', sales_total: 'Total sales', cash_sales: 'Cash sales',
  card_sales: 'Card sales', cash_refunds: 'Cash Refunds', expected_cash: 'Expected cash',
  counted_cash: 'Counted cash', cash_diff: 'Cash difference', receipt_designer: 'Receipt designer',
  design_hint: 'Adjust the receipt, watch the live preview, then save.', preview: 'Preview', save_design: 'Save design',
  reset_design: 'Restore default', test_print: 'Test print', sample_note: 'Sample data for preview',
  show_barcode: 'Show invoice barcode', printer_setup: 'Printer setup',
  printer_setup_hint: 'Choose your printer once in the browser print dialog. Chrome and Edge normally remember the last printer for this site, but a web page cannot select or bind a printer automatically because browsers block that.',
  printer_setup_steps: 'In the print dialog choose {paper} paper, {margins} margins, 100% scale, and turn off browser headers and footers. For printing without a dialog, set the receipt printer as the computer default and launch the browser in its direct-print mode.',
  no_margins: 'no', default_margins: 'default',
  layout: 'Layout', logo_pos: 'Logo position', align: 'Alignment', spacing: 'Spacing',
  show_cashier: 'Show cashier', show_customer: 'Show customer', show_branch: 'Show branch',
  show_vat_no: 'Show VAT number', show_crn: 'Show CRN', show_address: 'Show address',
  show_phone: 'Show phone', show_email: 'Show email', show_payment: 'Show payment method', show_item_sku: 'Show item SKU',
  crn: 'CRN', branch_name: 'Branch name', website: 'Website', thank_you: 'Thank you message',
  show_thank_you: 'Show thank-you message', thank_you_pos: 'Thank-you alignment',
  confirm_delete: 'Delete this record?', archive: 'Archive', role_owner: 'Owner', role_admin: 'Administrator',
  role_manager: 'Manager', role_cashier: 'Cashier', role_inventory: 'Inventory staff', role_accountant: 'Accountant',
  select_product: 'Choose a product', add_line: 'Add line', remove: 'Remove', vat_total: 'VAT',
  quick_add: 'Quick add', scan_hint: 'Scan or type a barcode then press Enter', no_register: 'The register is closed. Open it to start selling.',
  customer_required: 'Choose a customer for a credit sale.', short_payment: 'Payment is less than the total.',
  session_closed: 'Closed', session_open: 'Open', print_closing: 'Print closing report', view: 'View',
  product: 'Product', unit_price: 'Unit price', line_total: 'Line total', status: 'Status',
  wholesale: 'Wholesale', description: 'Description',
  pos_draft: 'Draft order', pos_new_invoice: 'New invoice', pos_auto_number: 'Assigned on save', pos_invoice_type: 'Invoice type',
  pos_simplified_invoice: 'Simplified tax invoice', pos_items: 'Items', pos_payable: 'Amount due',
  pos_hide_menu: 'Hide menu', pos_show_menu: 'Show menu', pos_scan: 'Scan barcode, then Enter', pos_product_search: 'Search products...',
  pos_grid: 'Grid', pos_list: 'List', pos_filters: 'Advanced search', pos_quick_add: 'Quick add',
  pos_stock_filter: 'Stock', pos_all_stock: 'All stock', pos_in_stock: 'In stock', pos_low_stock: 'Low',
  pos_out_stock: 'Out of stock', pos_sort_by: 'Sort by', pos_sort_name: 'Name', pos_sort_price: 'Price', pos_sort_stock: 'Stock',
  pos_invoice_items: 'Invoice items', pos_empty: 'Add a product or scan a barcode to start the invoice.',
  pos_note: 'Note', pos_add_note: 'Add note', pos_col_product: 'Product', pos_col_barcode: 'Barcode',
  pos_col_unit: 'Unit', pos_col_total: 'Total', pos_col_disc: 'Disc %', pos_col_disc_amt: 'Discount', pos_price_discount: 'Price / Disc',
  pos_col_vat: 'VAT %', pos_col_vat_amt: 'VAT', pos_col_net: 'Net', pos_col_note: 'Notes',
  pos_more: 'Invoice details', pos_showing: 'Showing', pos_load_more: 'Show more', pos_more_options: 'More options', pos_invoice_discount: 'Invoice discount', pos_invoice_note: 'Invoice note',
  pos_hold_new: 'Save and start new', pos_pending: 'Pending invoices', pos_print_order: 'Print receipt',
  pos_previous: 'Previous invoices', pos_cash_fund: 'Cash management', pos_shortcuts: 'Shortcuts',
  pos_close_screen: 'Close sales screen', pos_select_all: 'Select all', pos_selected: 'selected',
  pos_multi_edit: 'Multi-edit', pos_remove_selected: 'Remove selected',
  pos_clear_confirm: 'Clear the current invoice?',
  pos_resume_replaces: 'The current invoice will be held, then the selected invoice will resume.',
  pos_held_search: 'Search pending invoices...', pos_held_created: 'Created', pos_held_by: 'Created by',
  pos_held_contents: 'Contents', pos_nav_hint: 'Navigate results and rows', pos_held_delete_confirm: 'Delete this pending invoice?',
  pos_no_held: 'No pending invoices.', pos_register_open: 'Register open', pos_register_closed: 'Register closed',
  pos_open_register: 'Open register', pos_cash_moves: 'Cash movements', pos_no_cash_access: 'You cannot view the register.',
  pos_shortcut_ref: 'Shortcut reference', pos_shortcut_action: 'Action', pos_shortcut_key: 'Shortcut',
  pos_edit_qty: 'Edit quantity', pos_edit_price: 'Edit price', pos_prev_invoices: 'Previous invoices',
  pos_permission_price: 'You cannot change selling prices.', pos_permission_discount: 'You cannot apply discounts.',
  pos_select_item_first: 'Select an invoice item first.', pos_checkout_hint: 'Complete sale',
});

Object.assign(T.ar, {
  search_short: 'بحث', pos_catalog: 'المنتجات', pos_products: 'منتج',
  pos_frequent: 'الأكثر مبيعاً', pos_favorites: 'المفضلة', pos_recent: 'آخر ما بيع',
  pos_favorite: 'إضافة إلى المفضلة', pos_no_vat: 'بدون ضريبة', pos_wholesale_short: 'جملة',
  pos_item_discounts: 'خصم الأصناف', pos_remaining: 'المتبقي', pos_amount_paid: 'المدفوع',
  pos_charge_print: 'تحصيل وطباعة', pos_reprint_last: 'إعادة طباعة آخر إيصال', pos_drawer: 'درج النقد',
  pos_apply_discount: 'تطبيق خصم', pos_discount_amount: 'مبلغ الخصم', pos_discount_base: 'الإجمالي قبل الخصم', pos_apply: 'تطبيق',
  pos_processing: 'جارٍ التحصيل...', pos_empty_title: 'الفاتورة فارغة', pos_empty_hint: 'امسح باركود مباشرة أو انقر منتجاً من القائمة. F8 للبحث.',
  pos_empty_cat: 'لا توجد منتجات في هذا القسم.', pos_empty_filter_hint: 'جرّب تعديل البحث أو الفلاتر.',
  pos_no_products: 'لا توجد منتجات نشطة', pos_no_products_hint: 'أضف منتجات من شاشة المنتجات والمخزون.',
  pos_no_favorites: 'لا توجد منتجات في المفضلة', pos_no_frequent: 'لا توجد مبيعات كافية لاحتساب الأكثر مبيعاً', pos_no_recent: 'لا توجد مبيعات حديثة',
  pos_code: 'الكود / SKU / PLU', pos_price_override: 'سعر مخصص', pos_register_closed_hint: 'الصندوق مغلق. افتحه لتسجيل النقد.',
  pos_draft_restored: 'تم استرجاع الفاتورة غير المكتملة.',
  pos_scan_search: 'امسح الباركود أو ابحث عن منتج', pos_tap_review: 'اضغط للمراجعة', pos_in_cart: '{n} في الطلب',
  pos_stock_n: '{n} بالمخزون', pos_stock_low_n: 'متبقي {n}', pos_pending_short: 'معلقة',
  nav_sell: 'البيع', nav_sales_history: 'سجل المبيعات', held_invoices: 'الفواتير المعلقة',
  nav_products: 'المنتجات', nav_categories: 'التصنيفات', nav_stock_group: 'المخزون',
  stock_management: 'إدارة المخزون', stock_transfers: 'تحويلات المخزون', stock_adjustments: 'تسويات المخزون',
  accounts_balances: 'الحسابات والأرصدة', nav_smart_center: 'المركز الذكي',
  employees_roles: 'الموظفون والصلاحيات', roles_permissions: 'الأدوار والصلاحيات',
  nav_zatca: 'الفوترة الإلكترونية ZATCA', nav_collapse: 'طي القائمة', nav_expand: 'توسيع القائمة',
  nav_online: 'متصل', nav_offline: 'غير متصل', nav_account: 'حساب الموظف', nav_branch: 'الفرع',
  held_page_hint: 'استأنف فاتورة معلقة لإكمال البيع أو احذفها.', stock_page_hint: 'راقب الكميات والأصناف القليلة والنافدة وسوِّ الكميات.',
  stock_low_only: 'قليل المخزون', stock_out_only: 'نافد', adjust_stock: 'تسوية المخزون', new_adjustment: 'تسوية جديدة', new_transfer: 'تحويل جديد',
  move_transfer_out: 'تحويل صادر', move_transfer_in: 'تحويل وارد', no_moves: 'لا توجد حركات مخزون بعد.',
  categories_hint: 'تصنيفات المنتجات ومجموعاتها مع عدد الأصناف.', categories_empty: 'لا توجد تصنيفات بعد.',
  cat_view_products: 'عرض المنتجات', uncategorized: 'بدون تصنيف',
  accounts_hint: 'أرصدة العملاء والموردين المستحقة.', receivables: 'مستحق على العملاء', payables: 'مستحق للموردين',
  no_receivables: 'لا توجد أرصدة مستحقة على العملاء.', no_payables: 'لا توجد أرصدة مستحقة للموردين.',
  roles_hint: 'الأدوار وصلاحياتها الافتراضية. لتعديل صلاحيات موظف افتح شاشة الموظفين.', manage_employees: 'إدارة الموظفين',
  role_employees: 'موظف', zatca_admin_hint: 'تظهر هذه الشاشة فقط بعد تفعيل الفوترة الإلكترونية للمتجر من مسؤول المنصة.',
});
Object.assign(T.en, {
  search_short: 'Search', pos_catalog: 'Products', pos_products: 'products',
  pos_frequent: 'Frequently sold', pos_favorites: 'Favorites', pos_recent: 'Recently sold',
  pos_favorite: 'Toggle favorite', pos_no_vat: 'No VAT', pos_wholesale_short: 'Wholesale',
  pos_item_discounts: 'Item discounts', pos_remaining: 'Remaining', pos_amount_paid: 'Amount paid',
  pos_charge_print: 'Charge & print', pos_reprint_last: 'Reprint last', pos_drawer: 'Cash drawer',
  pos_apply_discount: 'Apply discount', pos_discount_amount: 'Discount amount', pos_discount_base: 'Subtotal before discount', pos_apply: 'Apply',
  pos_processing: 'Processing...', pos_empty_title: 'Order is empty', pos_empty_hint: 'Scan a barcode, or pick a product from the catalogue. F8 to search.',
  pos_empty_cat: 'No products in this category.', pos_empty_filter_hint: 'Try a different search or filter.',
  pos_no_products: 'No active products', pos_no_products_hint: 'Add products from the Products and inventory screen.',
  pos_no_favorites: 'No favorite products yet', pos_no_frequent: 'Not enough sales yet for frequently sold', pos_no_recent: 'No recent sales yet',
  pos_code: 'Code / SKU / PLU', pos_price_override: 'Custom price', pos_register_closed_hint: 'Register is closed. Open it to track cash.',
  pos_draft_restored: 'Your unfinished invoice was restored.',
  pos_scan_search: 'Scan barcode or search products', pos_tap_review: 'tap to review', pos_in_cart: '{n} in cart',
  pos_stock_n: '{n} in stock', pos_stock_low_n: '{n} left', pos_pending_short: 'Pending',
  nav_sell: 'Sell', nav_sales_history: 'Sales history', held_invoices: 'Held invoices',
  nav_products: 'Products', nav_categories: 'Categories', nav_stock_group: 'Stock',
  stock_management: 'Stock management', stock_transfers: 'Stock transfers', stock_adjustments: 'Stock adjustments',
  accounts_balances: 'Accounts and balances', nav_smart_center: 'Smart Center',
  employees_roles: 'Employees and roles', roles_permissions: 'Roles and permissions',
  nav_zatca: 'ZATCA and e-invoicing', nav_collapse: 'Collapse sidebar', nav_expand: 'Expand sidebar',
  nav_online: 'Online', nav_offline: 'Offline', nav_account: 'Employee account', nav_branch: 'Branch',
  held_page_hint: 'Resume a held invoice to finish the sale, or delete it.', stock_page_hint: 'Watch quantities, low stock and out-of-stock items, and adjust counts.',
  stock_low_only: 'Low stock', stock_out_only: 'Out of stock', adjust_stock: 'Adjust stock', new_adjustment: 'New adjustment', new_transfer: 'New transfer',
  move_transfer_out: 'Transfer out', move_transfer_in: 'Transfer in', no_moves: 'No stock movements yet.',
  categories_hint: 'Product categories and subcategories with item counts.', categories_empty: 'No categories yet.',
  cat_view_products: 'View products', uncategorized: 'Uncategorized',
  accounts_hint: 'Outstanding customer and supplier balances.', receivables: 'Customer receivables', payables: 'Supplier payables',
  no_receivables: 'No outstanding customer balances.', no_payables: 'No outstanding supplier balances.',
  roles_hint: 'Roles and their default permissions. Edit an employee permissions from the Employees screen.', manage_employees: 'Manage employees',
  role_employees: 'employees',   zatca_admin_hint: 'This screen appears only after the platform admin enables e-invoicing for the store.',
});

Object.assign(T.bn, T_BN);
Object.assign(T.ur, T_UR);

const t = (k) => (T[state.lang] && T[state.lang][k]) ?? (T.en && T.en[k]) ?? k;

// Permission keys are for the API. People pick permissions, so show a plain
// label instead of the dotted key. Keep the key in the label's title.
const PERM_LABELS = {
  'pos.use': ['Sell and take payments', 'البيع وتحصيل المدفوعات'],
  'sales.discount': ['Give discounts', 'منح الخصومات'],
  'sales.return': ['Process returns', 'معالجة المرتجعات'],
  'sales.void': ['Void a sale', 'إلغاء عملية بيع'],
  'customers.balance': ['Manage customer balances', 'إدارة أرصدة العملاء'],
  'products.manage': ['Add and edit products', 'إضافة وتعديل المنتجات'],
  'inventory.adjust': ['Adjust stock', 'تعديل المخزون'],
  'inventory.transfer': ['Transfer stock between branches', 'تحويل المخزون بين الفروع'],
  'purchases.manage': ['Manage purchases', 'إدارة المشتريات'],
  'expenses.manage': ['Record expenses', 'تسجيل المصروفات'],
  'cash.withdraw': ['Withdraw cash from the register', 'سحب نقدي من الصندوق'],
  'reports.view': ['View reports', 'عرض التقارير'],
  'register.close': ['Close the register', 'إغلاق الصندوق'],
  'register.reopen': ['Reopen the register', 'إعادة فتح الصندوق'],
  'settings.manage': ['Change store settings', 'تغيير إعدادات المتجر'],
  'employees.manage': ['Manage employees', 'إدارة الموظفين'],
  'audit.view': ['View the activity log', 'عرض سجل النشاط'],
};
const permLabel = (p) => {
  const label = PERM_LABELS[p];
  if (!label) return p;
  return state.lang === 'ar' ? label[1] : label[0];
};

// Official contact point for sales and support, shown on sign in and in settings.
const CONTACT_EMAIL = 'obizstudiosltd@proton.me';
const contactCard = () => `<div class="contact-card">
  <svg class="contact-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M3 21h18"/>
    <path d="M5 21V5.5A1.5 1.5 0 0 1 6.5 4h5A1.5 1.5 0 0 1 13 5.5V21"/>
    <path d="M13 21V10.5A1.5 1.5 0 0 1 14.5 9h3A1.5 1.5 0 0 1 19 10.5V21"/>
    <path d="M8 8h1.5M8 11.5h1.5M8 15h1.5M15.5 12.5H17M15.5 16H17"/>
  </svg>
  <div class="contact-body">
    <b>${t('contact_title')}</b>
    <span>${t('contact_note')}</span>
    <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>
  </div>
</div>`;

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (h) => `${Math.floor(Math.abs(h) / 100)}.${String(Math.abs(h) % 100).padStart(2, '0')}`;
// Official Saudi Riyal sign (SAMA). The paths are inlined so the symbol also
// prints inside the standalone receipt document, which has no index.html symbol.
const RIYAL_PATHS = '<path d="M699.62,1113.02h0c-20.06,44.48-33.32,92.75-38.4,143.37l424.51-90.24c20.06-44.47,33.31-92.75,38.4-143.37l-424.51,90.24Z"/><path d="M1085.73,895.8c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.33v-135.2l292.27-62.11c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.27V66.13c-50.67,28.45-95.67,66.32-132.25,110.99v403.35l-132.25,28.11V0c-50.67,28.44-95.67,66.32-132.25,110.99v525.69l-295.91,62.88c-20.06,44.47-33.33,92.75-38.42,143.37l334.33-71.05v170.26l-358.3,76.14c-20.06,44.47-33.32,92.75-38.4,143.37l375.04-79.7c30.53-6.35,56.77-24.4,73.83-49.24l68.78-101.97v-.02c7.14-10.55,11.3-23.27,11.3-36.97v-149.98l132.25-28.11v270.4l424.53-90.28Z"/>';
const riyal = () => `<svg class="riyal-icon" viewBox="0 0 1124.14 1256.39" fill="currentColor" role="img" aria-label="SAR">${RIYAL_PATHS}</svg>`;
// Figures that can go negative (net of refunds, register differences) need the sign kept.
const signedMoney = (h) => `${Number(h) < 0 ? '\u2212' : ''}${money(h)}`;
const signedSar = (h) => `${signedMoney(h)} ${riyal()}`;
const sar = signedSar;
const toHalalas = (s) => Math.round(Number(String(s).replace(',', '.')) * 100) || 0;
function downloadBlob(blob, filename) {
  // Android has no browser download shelf: save the file into Downloads directly.
  if (window.snsDesktop?.platform === 'android' && typeof window.snsDesktop.saveFile === 'function') {
    blob.arrayBuffer().then((buffer) => {
      const bytes = new Uint8Array(buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return window.snsDesktop.saveFile(String(filename || 'sns-file'), btoa(binary), blob.type || 'application/octet-stream');
    }).then((res) => { if (res && res.ok === false) toast(res.error || 'Could not save the file.', true); })
      .catch(() => { toast('Could not save the file.', true); });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const fmtTime = (ts) => new Date(ts).toLocaleString(state.lang === 'ar' ? 'ar-SA' : state.lang === 'ur' ? 'ur-PK' : state.lang === 'bn' ? 'bn-BD' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' });

const tenantSlug = /^\/s\/([a-z0-9][a-z0-9-]{1,40})(\/|$)/.exec(location.pathname)?.[1] || '';
const apiRoot = tenantSlug ? `/api/s/${tenantSlug}` : '/api';
const csrfKey = `pos_csrf${tenantSlug ? `_${tenantSlug}` : ''}`;
const logoKey = `pos_store_logo${tenantSlug ? `_${tenantSlug}` : ''}`;
const draftKey = `pos_draft${tenantSlug ? `_${tenantSlug}` : ''}`;
function savePosDraft() {
  try {
    if (!state.cart.length) { localStorage.removeItem(draftKey); return; }
    localStorage.setItem(draftKey, JSON.stringify({
      cart: state.cart, cartDiscount: state.cartDiscount, cartCustomer: state.cartCustomer,
      cartPayment: state.cartPayment, cartNote: state.cartNote, cartPaid: state.cartPaid,
      cartSplit: state.cartSplit, cashier: state.cashier, at: Date.now(),
    }));
  } catch { /* storage can be blocked or full */ }
}
function restorePosDraft() {
  try {
    const raw = localStorage.getItem(draftKey);
    if (!raw || state.cart.length) return false;
    const d = JSON.parse(raw);
    if (!d || !Array.isArray(d.cart) || !d.cart.length) return false;
    const lines = d.cart
      .map((l) => {
        if (!l) return null;
        const product = state.products.find((p) => p.id === Number(l.id) && p.active !== 0 && !p.stop_sale);
        if (!product) return null;
        const priceCustom = !!l.priceCustom;
        return {
          ...l, id: Number(l.id), priceCustom, qty: normalizeQty(l, l.qty),
          name_ar: product.name_ar, name_en: product.name_en, barcode: product.barcode || '',
          sku: product.sku || '', unit: product.unit || '', image: product.image || '',
          // Keep a manual price override; other lines use the current shelf price.
          price: priceCustom ? Number(l.price) || 0 : product.price,
          discount: Math.max(0, Math.min(100, Number(l.discount) || 0)),
        };
      })
      .filter(Boolean);
    if (!lines.length) { localStorage.removeItem(draftKey); return false; }
    state.cart = lines;
    state.cartDiscount = Math.max(0, Number(d.cartDiscount) || 0);
    state.cartCustomer = state.customers.some((c) => c.id === Number(d.cartCustomer)) ? Number(d.cartCustomer) : null;
    state.cartPayment = ['cash', 'card', 'mada', 'transfer', 'credit', 'split'].includes(d.cartPayment) ? d.cartPayment : 'cash';
    state.cartNote = String(d.cartNote || '').slice(0, 300);
    state.cartPaid = String(d.cartPaid || '');
    state.cartSplit = d.cartSplit && typeof d.cartSplit === 'object' ? d.cartSplit : {};
    return true;
  } catch { localStorage.removeItem(draftKey); return false; }
}
function applyLocalLogo(settings) {
  const localLogo = localStorage.getItem(logoKey);
  if (localLogo && settings?.seller) settings.seller.logo = localLogo;
  return settings;
}

async function api(method, path, body, _retried = false) {
  let res;
  try {
    res = await fetch(path.replace(/^\/api/, apiRoot), {
      method,
      headers: { 'content-type': 'application/json', ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    const err = new Error(friendlyMessage('offline', state.lang));
    err.offline = true;
    throw err;
  }
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  // The session check token can change after a reload, a password change or an
  // account switch. Read the current token from /api/state and try once more.
  if (res.status === 403 && data.error?.code === 'csrf' && !_retried) {
    try {
      const fresh = await fetch(`${apiRoot}/state`, { headers: { 'content-type': 'application/json' } });
      const info = await fresh.json().catch(() => ({}));
      if (info.csrf) { state.csrf = info.csrf; try { localStorage.setItem(csrfKey, info.csrf); } catch { /* ignore */ } }
    } catch { /* ignore */ }
    return api(method, path, body, true);
  }
  if (!res.ok) {
    // Customers only see simple language. Technical details stay in diagnostics.
    const err = new Error(friendlyMessage({ code: data.error?.code, message: data.error?.message, status: res.status }, state.lang));
    err.code = data.error?.code || '';
    err.status = res.status;
    err.technical = isTechnicalText(data.error?.message || '');
    // The 3-day offline lock can start while the app is open. Show the lock screen at once.
    if (err.code === 'licence_locked') { try { renderLicenceLock(); } catch { /* ignore */ } }
    throw err;
  }
  return data;
}

// ---------- boot ----------
async function boot() {
  // Apply /config.json (colours, brand name, hidden menu items) at runtime.
  await configReady;
  if (siteConfig.brand.name) T.en.app = siteConfig.brand.name;
  if (siteConfig.brand.nameAr || siteConfig.brand.name) T.ar.app = siteConfig.brand.nameAr || siteConfig.brand.name;
  applyUiFont();
  document.documentElement.lang = state.lang;
  document.documentElement.dir = state.lang === 'ar' || state.lang === 'ur' ? 'rtl' : 'ltr';
  const savedCsrf = localStorage.getItem(csrfKey);
  if (savedCsrf) state.csrf = savedCsrf;
  // The logo animation greets the first load of a session, not every render.
  let firstLoad = true;
  try {
    firstLoad = !sessionStorage.getItem('pos_splashed');
    sessionStorage.setItem('pos_splashed', '1');
  } catch { /* private mode */ }
  if (firstLoad) splash();
  try {
    const s = await api('GET', '/api/state');
    if (s.csrf) { state.csrf = s.csrf; try { localStorage.setItem(csrfKey, s.csrf); } catch { /* ignore */ } }
    state.needsSetup = false;
    state.needsEnrolment = !!s.needsEnrolment;
    state.invitedEmail = '';
    state.needsOnboarding = !!s.needsOnboarding;
    state.businessCategory = s.businessCategory || '';
    state.needsDesktop = !!s.needsDesktop;
    state.onlineReadOnly = !!s.onlineReadOnly;
    state.onlineOptions = s.onlineOptions || null;
    state.authed = s.authed;
    state.features = Array.isArray(s.features) ? s.features : null;
    state.subscription = s.subscription || null;
    state.user = s.user || null;
    state.branches = Array.isArray(s.branches) ? s.branches : [];
    state.branchId = state.user?.branchId || state.branches[0]?.id || 0;
    if (!state.cashier && state.user?.name) state.cashier = state.user.name;
  } catch (e) {
    if (e && e.code === 'licence_locked') { renderLicenceLock(); return; }
    if (e && e.code === 'local_store_failed') {
      let detail = '';
      try { detail = localStorage.getItem('pos_android_boot_error') || ''; } catch { /* ignore */ }
      renderBootFailure(detail || e.message, true);
      return;
    }
    state.authed = false;
  }
  if (window.snsDesktop && !state.authed) {
    try {
      const info = await fetch('/local-cloud/status', { cache: 'no-store' });
      if (info.ok) state.cloudInfo = await info.json();
    } catch { /* keep */ }
  }
  if (state.authed && state.needsOnboarding) { await renderOnboarding(); return; }
  let draftRestored = false;
  if (state.authed) {
    if (state.onlineReadOnly) {
      // Online page for a Windows-app store: read the synced daily totals only.
      state.dataReady = true;
      state.view = 'dashboard';
    } else {
      await loadData(); state.dataReady = true;
      draftRestored = restorePosDraft();
      if (draftRestored) { state.view = 'pos'; state.focusScan = true; }
      if (state.productsTruncated) setTimeout(() => toast(setupText('قائمة المنتجات كبيرة. استخدم تطبيق SnS PoS لـ Windows للكتالوج الكامل.', 'The product list is large. Use the SnS PoS Windows app for the full catalogue.')), 1200);
    }
  }
  render();
  if (window.snsDesktop) watchLicenceLock();
  if (window.snsDesktop) checkInternetStatus().then((online) => {
    if (online === state.internetOnline) return;
    state.internetOnline = online;
    if (state.view === 'advanced' && state.authed && state.dataReady) render();
  }).catch(() => {});
  if (!state.onlineReadOnly && state.authed && state.dataReady && state.needsDesktop) setTimeout(() => maybeShowDesktopPrompt(), 900);
  if (draftRestored) setTimeout(() => toast(t('pos_draft_restored')), 300);
}

// Big formats (grocery, supermarket, pharmacy, wholesale, or 8000+ products)
// continue on the Windows app. Small formats can stay in the browser.
function maybeShowDesktopPrompt() {
  if (!state.needsDesktop || state.onlineReadOnly || window.snsDesktop || state.desktopPromptShown) return;
  try { if (sessionStorage.getItem('pos_desktop_prompt') === '1') return; } catch { /* ignore */ }
  state.desktopPromptShown = true;
  try { sessionStorage.setItem('pos_desktop_prompt', '1'); } catch { /* ignore */ }
  const L = setupText;
  openModal(`<h2>${L('تطبيق Windows لسوبرماركتك', 'Windows app for your store')}</h2>
    <p class="muted">${L('المتاجر الكبيرة تُدار على تطبيق SnS PoS لـ Windows. نزّل التطبيق، ثم استعد نسختك الاحتياطية عليه بعد موافقة الإدارة.', 'Large stores run on the SnS PoS Windows app. Download the app, then restore your backup on it after admin approval.')}</p>
    <div class="row" style="margin-top:12px">
      <a class="btn brass" href="/download" target="_blank" rel="noopener">${L('تنزيل تطبيق Windows', 'Download Windows app')}</a>
      <button class="btn line" id="dp-close">${L('لاحقاً', 'Later')}</button>
    </div>`);
  document.getElementById('dp-close')?.addEventListener('click', closeModal);
}
let loadDataSeq = 0;
async function loadData() {
  const seq = ++loadDataSeq;
  const query = state.branchId ? `?branch=${state.branchId}` : '';
  const [p, s, c, sup] = await Promise.all([api('GET', `/api/products${query}`), api('GET', '/api/settings'),
    api('GET', '/api/customers'), api('GET', '/api/suppliers').catch(() => ({ suppliers: [] }))]);
  // A newer refresh already started: keep its newer data, not this older reply.
  if (seq !== loadDataSeq) return false;
  state.products = p.products;
  state.productsTruncated = !!p.truncated;
  state.customers = c.customers || [];
  if (sup.suppliers) state.suppliers = sup.suppliers;
  if (p.branch?.id) state.branchId = p.branch.id;
  state.settings = applyLocalLogo(s.settings);
  applyUiFont();
  if (s.account) state.account = s.account;
  if (Array.isArray(s.branches) && s.branches.length) state.branches = s.branches;
  const session = localStorage.getItem(csrfKey);
  if (session) state.csrf = session;
  return true;
}

// ---------- shell ----------
// ---------- first run ----------
// A short logo animation covers the first paint so the app never flashes empty.
function splash() {
  if (document.querySelector('.splash')) return;
  const el = document.createElement('div');
  el.className = 'splash';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = '<img src="/brand/social/sns-pos-social-1080x1080.png" alt="" width="220" height="220">';
  document.body.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 500);
  }, 850);
}

// Placeholder layout while the first load runs, shaped like the real shell.
function renderSkeleton() {
  const bar = (w) => `<span class="sk-bar" style="width:${w}"></span>`;
  const card = `<div class="sk-card">${bar('40%')}${bar('70%')}${bar('55%')}</div>`;
  $app.innerHTML = `
    <div class="app-shell sk-shell">
      <aside class="sidebar">
        <div class="side-brand"><img class="side-logo" src="/brand/social/sns-pos-sidebar-dark-1700x780.png" alt="SnS POS" width="918" height="565"></div>
        <div class="sk-nav">${Array.from({ length: 7 }, () => '<span class="sk-line"></span>').join('')}</div>
      </aside>
      <div class="workspace">
        <main>
          <div class="sk-head">${bar('30%')}${bar('18%')}</div>
          <div class="sk-grid">${card}${card}${card}${card}</div>
          <div class="sk-panel"><span class="sk-line"></span><span class="sk-line"></span><span class="sk-line"></span><span class="sk-line"></span><span class="sk-line"></span></div>
        </main>
      </div>
    </div>`;
}

function onboardingEmployee(index, roles) {
  const roleKeys = Object.keys(roles);
  const base = roles.cashier || [];
  return `<div class="ob-emp" data-index="${index}">
    <div class="ob-emp-top">
      <label>${t('onboard_emp_name')}<input class="ob-emp-name" maxlength="80" required></label>
      <label>${t('onboard_role')}<select class="ob-emp-role">${roleKeys.map((r) => `<option value="${r}"${r === 'cashier' ? ' selected' : ''}>${esc(t(`role_${r}`))}</option>`).join('')}</select></label>
      <label>${t('pin')}<input class="ob-emp-pin" inputmode="numeric" maxlength="8" placeholder="4 to 8 digits"></label>
    </div>
    <div class="ob-perms-label">${t('onboard_access')}</div>
    <div class="ob-perms">${(state.permList?.permissions || []).map((p) => `<label class="ob-perm"><input type="checkbox" value="${p}"${base.includes(p) ? ' checked' : ''}><span>${esc(permLabel(p))}</span></label>`).join('')}</div>
    <button type="button" class="btn line sm ob-emp-del">${t('onboard_remove')}</button>
  </div>`;
}

async function renderOnboardingLegacy() {
  document.documentElement.lang = state.lang;
  document.documentElement.dir = state.lang === 'ar' || state.lang === 'ur' ? 'rtl' : 'ltr';
  let seller = state.settings?.seller || {};
  let store = state.settings?.store || {};
  try {
    const res = await api('GET', '/api/settings');
    state.settings = applyLocalLogo(res.settings);
    if (res.account) state.account = res.account;
    seller = state.settings.seller || {};
    store = state.settings.store || {};
  } catch { /* fall back to what we already have */ }
  if (!state.permList) {
    try {
      const p = await api('GET', '/api/permissions');
      state.permList = { permissions: p.permissions || [], roles: p.roles || {} };
    } catch { state.permList = { permissions: [], roles: {} }; }
  }
  if (!state.authed) { renderAuth(); return; }
  const roles = state.permList.roles;
  const currencies = ['SAR', 'AED', 'KWD', 'QAR', 'BHD', 'OMR', 'EGP', 'USD'];
  const team = state.obTeam || 'none';
  $app.innerHTML = `
    <div class="onboard-wrap">
      <div class="onboard">
        <img class="onboard-logo" src="/brand/social/sns-pos-stacked-800x470.png" alt="SnS POS" width="210" height="123">
        <h1>${t('onboard_title')}</h1>
        <p class="muted">${t('onboard_sub')}</p>
        <form id="ob-form">
          <h2>${t('onboard_business')}</h2>
          <label class="ob-field"><span class="req">${t('seller_name')}</span><input id="ob-name" maxlength="120" required value="${esc(seller.name || '')}" ${seller.name && seller.name !== 'SnS POS' ? 'readonly' : ''}></label>
          ${seller.name && seller.name !== 'SnS POS' ? `<p class="muted" style="font-size:12px">${setupText('يُدار اسم المتجر من الإدارة. تواصل مع الإدارة لتغييره.', 'The store name is managed by the administrator. Contact the administrator to change it.')}</p>` : ''}
          <div class="ob-grid">
            <label class="ob-field"><span class="req">${t('vat_no')}</span><input id="ob-vat" maxlength="20" inputmode="numeric" value="${esc(seller.vat || '')}"></label>
            <label class="ob-field">${t('crn')}<input id="ob-crn" maxlength="20" inputmode="numeric" value="${esc(seller.crn || '')}"></label>
          </div>
          <div class="ob-grid">
            <label class="ob-field">${t('phone')}<input id="ob-phone" maxlength="30" inputmode="tel" value="${esc(store.phone || '')}"></label>
            <label class="ob-field">${t('city')}<input id="ob-city" maxlength="80" value="${esc(seller.city || '')}"></label>
          </div>
          <label class="ob-field"><span class="req">${t('address')}</span><input id="ob-address" maxlength="200" value="${esc(seller.address || '')}"></label>
          <div class="ob-grid">
            <label class="ob-field">${t('onboard_currency')}<select id="ob-currency">${currencies.map((c) => `<option value="${c}"${c === (store.currency || 'SAR') ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
            <label class="ob-field">${t('onboard_vat_rate')}<input id="ob-vat-rate" type="number" min="0" max="100" value="${Number(store.vat_rate ?? 15)}"></label>
          </div>
          <h2>${t('onboard_team')}</h2>
          <p class="muted">${t('onboard_team_q')}</p>
          <div class="row ob-team">
            <button type="button" class="btn line grow" data-team="none" aria-pressed="${team !== 'yes'}">${t('onboard_team_no')}</button>
            <button type="button" class="btn line grow" data-team="yes" aria-pressed="${team === 'yes'}">${t('onboard_team_yes')}</button>
          </div>
          <div id="ob-employees" ${team === 'yes' ? '' : 'hidden'}>
            <div id="ob-list">${(state.obEmployees || []).map((_, i) => onboardingEmployee(i, roles)).join('') || onboardingEmployee(0, roles)}</div>
            <button type="button" class="btn line sm" id="ob-add">${t('onboard_add')}</button>
          </div>
          <div class="err" id="ob-err" hidden></div>
          <button class="btn brass ob-submit" id="ob-submit">${t('onboard_finish')}</button>
        </form>
        <div class="ob-foot">
          <button type="button" class="ghost" id="ob-lang">${t('lang')}</button>
          <button type="button" class="ghost" id="ob-logout">${t('logout')}</button>
        </div>
      </div>
    </div>`;
  const list = document.getElementById('ob-list');
  const addEmployee = () => {
    const div = document.createElement('div');
    div.innerHTML = onboardingEmployee(Date.now(), roles);
    list.appendChild(div.firstElementChild);
    wireEmployee(list.lastElementChild);
  };
  const wireEmployee = (row) => {
    if (!row) return;
    row.querySelector('.ob-emp-role').addEventListener('change', (event) => {
      const defaults = roles[event.target.value] || [];
      row.querySelectorAll('.ob-perm input').forEach((box) => { box.checked = defaults.includes(box.value); });
    });
    row.querySelector('.ob-emp-del').addEventListener('click', () => {
      if (list.children.length > 1) row.remove();
      else toast(t('onboard_keep_one'), true);
    });
  };
  list.querySelectorAll('.ob-emp').forEach(wireEmployee);
  document.getElementById('ob-add').addEventListener('click', addEmployee);
  document.getElementById('ob-lang').addEventListener('click', () => {
    state.lang = state.lang === 'ar' ? 'en' : state.lang === 'en' ? 'bn' : state.lang === 'bn' ? 'ur' : 'ar';
    localStorage.setItem('pos_lang', state.lang);
    renderOnboarding();
  });
  document.getElementById('ob-logout').addEventListener('click', async () => {
    try { await api('POST', '/api/logout'); } catch { /* ignore */ }
    localStorage.removeItem(csrfKey); localStorage.removeItem(logoKey); localStorage.removeItem(draftKey);
    try { recovery?.clear(); } catch { /* ignore */ }
    location.reload();
  });
  document.querySelectorAll('[data-team]').forEach((button) => button.addEventListener('click', () => {
    state.obTeam = button.dataset.team;
    const yes = state.obTeam === 'yes';
    document.getElementById('ob-employees').hidden = !yes;
    document.querySelectorAll('[data-team]').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.team === 'yes') === yes)));
  }));
  document.getElementById('ob-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const err = document.getElementById('ob-err');
    err.hidden = true;
    const name = document.getElementById('ob-name').value.trim();
    if (!name) { err.textContent = t('onboard_required'); err.hidden = false; return; }
    const submit = document.getElementById('ob-submit');
    submit.disabled = true;
    submit.textContent = t('onboard_saving');
    const employees = document.getElementById('ob-employees').hidden ? [] : [...document.querySelectorAll('.ob-emp')].map((row) => ({
      name: row.querySelector('.ob-emp-name').value.trim(),
      role: row.querySelector('.ob-emp-role').value,
      pin: row.querySelector('.ob-emp-pin').value.trim(),
      permissions: [...row.querySelectorAll('.ob-perm input:checked')].map((box) => box.value),
    })).filter((e) => e.name);
    try {
      await api('PUT', '/api/settings', {
        seller: {
          name, vat: document.getElementById('ob-vat').value.trim(),
          crn: document.getElementById('ob-crn').value.trim(),
          city: document.getElementById('ob-city').value.trim(),
          address: document.getElementById('ob-address').value.trim(),
        },
        store: {
          phone: document.getElementById('ob-phone').value.trim(),
          currency: document.getElementById('ob-currency').value,
          vat_rate: Number(document.getElementById('ob-vat-rate').value) || 0,
        },
      });
      for (const employee of employees) await api('POST', '/api/employees', employee);
      await api('POST', '/api/onboarding', {});
      state.obTeam = null;
      state.obEmployees = null;
      state.needsOnboarding = false;
      state.loaded = {}; state.dashboard = null; state.report = null;
      await loadData();
      state.dataReady = true;
      render();
      toast(t('onboard_done'));
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
      submit.disabled = false;
      submit.textContent = t('onboard_finish');
    }
  });
}

// ---------- guided first-time setup ----------
// One short path for an ordinary shop owner: get started, store details,
// language and money, receipt printer, products, first backup. Everything is
// saved as the customer goes, and technical choices stay out of sight.
const APP_VERSION = '1.1.0';
const backupKey = () => `pos_last_backup${tenantSlug ? `_${tenantSlug}` : ''}`;
function backupDone() {
  state.lastBackupAt = new Date().toISOString();
  try { localStorage.setItem(backupKey(), state.lastBackupAt); } catch { /* private mode */ }
}
function backupStatusText() {
  if (!state.lastBackupAt) return setupText('لم تُنشئ نسخة احتياطية بعد.', 'No backup yet.');
  let when = state.lastBackupAt;
  try { when = new Date(state.lastBackupAt).toLocaleString(state.lang === 'ar' ? 'ar-SA' : state.lang === 'ur' ? 'ur-PK' : state.lang === 'bn' ? 'bn-BD' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }); } catch { /* keep raw */ }
  return setupText(`آخر نسخة احتياطية: ${when}`, `Last backup: ${when}`);
}
function setupText(ar, en, bn, ur) { return state.lang === 'ar' ? ar : state.lang === 'bn' ? (bn || UI_BN[en] || en) : state.lang === 'ur' ? (ur || UI_UR[en] || en) : en; }
function readBackupData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const products = Array.isArray(data.products) ? data.products : [];
  const sales = Array.isArray(data.sales) ? data.sales : [];
  const settings = data.settings && typeof data.settings === 'object' ? data.settings : null;
  if (!products.length && !sales.length && !settings) return null;
  return { products, sales, settings };
}
function confirmRestore(data, verified, afterRestore) {
  const L = setupText;
  const sellerName = verified.settings?.seller?.name || data.store_name || L('متجر بدون اسم', 'Unnamed store');
  const lastSale = verified.sales.length ? new Date(Math.max(...verified.sales.map((s) => Number(s.ts) || 0))).toLocaleDateString(state.lang === 'ar' ? 'ar-SA' : state.lang === 'ur' ? 'ur-PK' : state.lang === 'bn' ? 'bn-BD' : 'en-GB') : '';
  openModal(`<h2>${L('استعادة نسخة احتياطية', 'Restore Backup')}</h2>
    <div class="card" style="margin:8px 0">
      <div><b>${esc(sellerName)}</b></div>
      <div class="muted">${L('عدد المنتجات', 'Products')}: ${verified.products.length}</div>
      <div class="muted">${L('عدد المبيعات', 'Sales')}: ${verified.sales.length}${lastSale ? ` (${L('آخر بيع', 'last sale')}: ${esc(lastSale)})` : ''}</div>
    </div>
    <p class="muted" style="font-size:13px">${L('تستبدل الاستعادة المنتجات والمبيعات والإعدادات الحالية بمحتوى هذا الملف. لا يمكن التراجع بعد التأكيد.', 'Restoring replaces the current products, sales and settings with the contents of this file. This cannot be undone.')}</p>
    <div class="err" id="restore-err" hidden></div>
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="restore-do">${L('استعادة النسخة', 'Restore Backup')}</button>
      <button class="btn line" id="restore-cancel">${L('الاحتفاظ بالبيانات الحالية', 'Keep Current Data')}</button>
    </div>`);
  document.getElementById('restore-cancel').addEventListener('click', closeModal);
  document.getElementById('restore-do').addEventListener('click', async () => {
    const button = document.getElementById('restore-do');
    const errBox = document.getElementById('restore-err');
    button.disabled = true;
    try {
      await api('POST', '/api/backup', { backup: data });
      closeModal();
      if (afterRestore) await afterRestore();
    } catch (e) {
      if (e.code === 'approval_required') {
        try {
          await api('POST', '/api/requests', { kind: 'restore', label: L('استعادة نسخة احتياطية', 'Restore backup'), backup: data });
          closeModal();
          openModal(`<h2>${L('تم إرسال طلب الاستعادة', 'Restore request sent')}</h2>
            <p class="muted">${L('سيراجع مسؤول المنصة طلبك. بعد الموافقة، أعد تحميل الصفحة أو سجّل الدخول مرة أخرى لرؤية البيانات المستعادة.', 'The platform admin will review your request. After approval, reload the page or sign in again to see the restored data.')}</p>
            <div class="row" style="margin-top:14px"><button class="btn grow" id="rr-close">${L('حسناً', 'OK')}</button></div>`);
          document.getElementById('rr-close')?.addEventListener('click', closeModal);
          toast(L('طلب الاستعادة بانتظار موافقة المسؤول.', 'Restore request is waiting for admin approval.'));
          return;
        } catch (reqErr) {
          if (errBox) { errBox.textContent = reqErr.message; errBox.hidden = false; }
          else toast(reqErr.message, true);
          button.disabled = false;
          return;
        }
      }
      modalError('restore-err', e);
      button.disabled = false;
    }
  });
}

async function renderOnboarding() {
  document.documentElement.lang = state.lang;
  document.documentElement.dir = state.lang === 'ar' || state.lang === 'ur' ? 'rtl' : 'ltr';
  if (!state.authed) { renderAuth(); return; }
  if (!state.setup) state.setup = { step: 'welcome', loaded: false, parsed: null };
  if (!state.setup.loaded) {
    try {
      const res = await api('GET', '/api/settings');
      state.settings = applyLocalLogo(res.settings);
      if (Array.isArray(res.branches) && res.branches.length) state.branches = res.branches;
    } catch { /* use defaults */ }
    state.setup.loaded = true;
  }
  const ar = state.lang === 'ar';
  const L = setupText;
  const se = state.settings?.seller || {};
  const st = state.settings?.store || {};
  const step = state.setup.step;
  if (step === 'printer') {
    try { const p = await api('GET', '/api/printers'); state.printers = p.printers || []; } catch { /* keep */ }
  }
  const steps = ['welcome', 'business', 'money', 'printer', 'products', 'backup'];
  const active = Math.max(0, steps.indexOf(step));
  const doneAll = step === 'done';
  const head = (title, hint) => `<div class="setup-progress" aria-hidden="true">${steps.map((_, i) => `<span class="${doneAll || i <= active ? 'on' : ''}"></span>`).join('')}</div>
    ${step === 'welcome' ? '' : `<div class="setup-step">${L(`الخطوة ${active + 1} من ${steps.length}`, `Step ${active + 1} of ${steps.length}`)}</div>`}
    <h1>${title}</h1><p class="muted">${hint}</p>`;

  let body = '';
  if (step === 'welcome') {
    body = `${head(L('مرحباً بك في SnS PoS', 'Welcome to SnS PoS'), L('لنجهّز سوبرماركتك في خطوات قصيرة.', "Let's get your supermarket ready in a few short steps."))}
      <div class="setup-actions">
        <button class="btn brass" id="su-start">${L('ابدأ الآن', 'Get Started')}</button>
      </div>
      <div class="setup-recover">
        <b>${L('مرحباً بعودتك. لنجهّز سوبرماركتك.', "Welcome back. Let's restore your supermarket.")}</b>
        <p class="muted">${L('هل لديك نسخة احتياطية من جهاز سابق؟', 'Do you have a backup from another computer?')}</p>
        <div class="row">
          <button class="btn line" id="su-restore">${L('استعادة من نسخة احتياطية', 'Restore From Backup')}</button>
          <button class="btn line" id="su-new">${L('الإعداد كمتجر جديد', 'Set Up As New')}</button>
        </div>
        <input type="file" id="su-restore-file" accept=".json,application/json" hidden>
        <div class="err" id="su-err" hidden></div>
      </div>`;
  } else if (step === 'business') {
    body = `${head(L('بيانات متجرك', 'Your store details'), L('نستخدم هذه البيانات في الفواتير والإيصالات.', 'We use these details on receipts and invoices.'))}
      <div class="err" id="su-err" hidden></div>
      <label class="ob-field"><span class="req">${L('اسم المتجر', 'Store name')}</span><input id="su-name" maxlength="120" value="${esc(se.name || '')}" placeholder="${L('سوبرماركت النور', 'Al Noor Supermarket')}" ${se.name && se.name !== 'SnS POS' ? 'readonly' : ''}></label>
      ${se.name && se.name !== 'SnS POS' ? `<p class="muted" style="font-size:12px">${L('يُدار اسم المتجر من الإدارة. تواصل مع الإدارة لتغييره.', 'The store name is managed by the administrator. Contact the administrator to change it.')}</p>` : ''}
      <div class="ob-grid">
        <label class="ob-field">${L('الرقم الضريبي', 'VAT number')}<input id="su-vat" maxlength="20" inputmode="numeric" dir="ltr" value="${esc(se.vat || '')}"></label>
        <label class="ob-field">${L('المدينة', 'City')}<input id="su-city" maxlength="80" value="${esc(se.city || '')}"></label>
      </div>
      <div class="ob-grid">
        <label class="ob-field">${L('رقم الهاتف', 'Phone')}<input id="su-phone" maxlength="30" inputmode="tel" dir="ltr" value="${esc(st.phone || '')}"></label>
        <label class="ob-field">${L('العنوان', 'Address')}<input id="su-addr" maxlength="200" value="${esc(se.address || '')}"></label>
      </div>
      <div class="row setup-nav" style="margin-top:14px">
        <button class="btn line" id="su-back">${L('رجوع', 'Back')}</button>
        <button class="btn brass grow" id="su-next">${L('متابعة', 'Continue')}</button>
      </div>`;
  } else if (step === 'money') {
    const currencies = ['SAR', 'AED', 'KWD', 'QAR', 'BHD', 'OMR', 'EGP', 'USD'];
    body = `${head(L('اللغة والعملة', 'Language and money'), L('يمكنك تغيير أي إعداد لاحقاً من الإعدادات.', 'You can change any of these later in Settings.'))}
      <div class="ob-field"><span>${L('لغة التطبيق', 'App language')}</span>
        <div class="row">
          <button class="btn ${state.lang === 'ar' ? '' : 'line'}" id="su-lang-ar" type="button">العربية</button>
          <button class="btn ${state.lang === 'en' ? '' : 'line'}" id="su-lang-en" type="button">English</button>
          <button class="btn ${state.lang === 'bn' ? '' : 'line'}" id="su-lang-bn" type="button">বাংলা</button>
          <button class="btn ${state.lang === 'ur' ? '' : 'line'}" id="su-lang-ur" type="button">اردو</button>
        </div>
      </div>
      <div class="ob-grid">
        <label class="ob-field">${L('العملة', 'Currency')}<select id="su-currency">${currencies.map((c) => `<option value="${c}"${c === (st.currency || 'SAR') ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
        <label class="ob-field">${L('نسبة الضريبة %', 'VAT rate %')}<input id="su-vat-rate" type="number" min="0" max="100" value="${Number(st.vat_rate ?? 15)}"></label>
      </div>
      <div class="err" id="su-err" hidden></div>
      <div class="row setup-nav" style="margin-top:14px">
        <button class="btn line" id="su-back">${L('رجوع', 'Back')}</button>
        <button class="btn brass grow" id="su-next">${L('متابعة', 'Continue')}</button>
      </div>`;
  } else if (step === 'printer') {
    const list = state.printers || [];
    const rows = list.map((p) => `<div class="setup-printer-row">
        <div><b>${esc(p.name)}</b><div class="muted">${p.paper_width || 80} mm · ${p.transport === 'browser' ? L('نافذة الطباعة العادية', 'Normal print window') : L('طابعة شبكة', 'Network printer')}</div></div>
        <div class="row">
          <span class="pill ${p.last_status === 'online' ? '' : p.last_status === 'offline' ? 'no' : 'partial'}">${p.last_status === 'online' ? L('جاهزة', 'Ready') : p.last_status === 'offline' ? L('غير متصلة', 'Not connected') : L('لم تُختبر', 'Not tested')}</span>
          <button class="btn line sm" data-su-test="${p.id}">${L('طباعة إيصال تجريبي', 'Print Test Receipt')}</button>
        </div>
      </div>`).join('');
    body = `${head(L('طابعة الإيصالات', 'Choose your receipt printer'), L('اختر الطابعة أو أضف واحدة. يمكنك الاستمرار بدون طابعة الآن.', 'Choose a printer or add one. You can also continue without a printer for now.'))}
      ${list.length ? `<div class="setup-printers">${rows}</div>` : `<p class="muted">${L('لا توجد طابعة مضافة بعد.', 'No printer added yet.')}</p>`}
      <div class="card setup-printer-add">
        <h2>${L('إضافة طابعة', 'Add a printer')}</h2>
        <label class="field"><span>${L('اسم الطابعة', 'Printer name')}</span><input id="su-pr-name" maxlength="60" value="${L('طابعة الكاشير', 'Receipt printer')}"></label>
        <label class="field"><span>${L('نوع الاتصال', 'Connection')}</span><select id="su-pr-transport">
          <option value="agent">${L('طابعة على الشبكة أو USB (موصى به)', 'Network or USB printer (recommended)')}</option>
          <option value="browser">${L('استخدام نافذة الطباعة العادية في Windows', 'Use the normal Windows print window')}</option>
        </select></label>
        <div id="su-pr-net">
          <label class="field"><span>${L('عنوان الطابعة', 'Printer address')}</span><input id="su-pr-host" dir="ltr" placeholder="192.168.1.50"></label>
          <p class="muted" style="font-size:12px">${L('اطبع صفحة معلومات من الطابعة لتجد العنوان، أو انظر الملصق أسفلها. مثال: 192.168.1.50', 'Print the printer information page to find the address, or look at the label under it. Example: 192.168.1.50')}</p>
          <details class="adv-fold"><summary>${L('إعدادات متقدمة', 'Advanced Settings')}</summary>
            <label class="field"><span>${L('المنفذ', 'Port')}</span><input id="su-pr-port" type="number" min="1" max="65535" value="9100" dir="ltr"></label>
          </details>
        </div>
        <label class="field"><span>${L('حجم الورق', 'Paper size')}</span><select id="su-pr-paper"><option value="80">80 mm</option><option value="58">58 mm</option></select></label>
        <div class="err" id="su-pr-err" hidden></div>
        <button class="btn" id="su-pr-add">${L('حفظ الطابعة', 'Save Printer')}</button>
      </div>
      <div class="err" id="su-err" hidden></div>
      <div class="row setup-nav" style="margin-top:14px">
        <button class="btn line" id="su-back">${L('رجوع', 'Back')}</button>
        <button class="btn brass grow" id="su-next">${L('متابعة', 'Continue')}</button>
      </div>`;
  } else if (step === 'products') {
    const preview = state.setup.previewHtml || '';
    body = `${head(L('أضف منتجاتك', 'Add your products'), L('استورد ملف المنتجات من الكاشير القديم أو من Excel، أو تخطَّ هذه الخطوة وأضف المنتجات لاحقاً.', 'Import your product file from your old till or Excel, or skip and add products later.'))}
      <div class="card">
        <p class="muted">${L('اختر ملف CSV أو TSV. يجب أن يحتوي الصف الأول على أسماء الأعمدة مثل: Product, Price, Barcode.', 'Choose a CSV or TSV file. The first row must have column names such as Product, Price and Barcode.')}</p>
        <label class="field"><span>${L('ملف المنتجات', 'Product file')}</span><input type="file" id="su-import-file" accept=".csv,.tsv,.txt"></label>
        <div id="su-preview">${preview}</div>
        <div class="err" id="su-err" hidden></div>
        <div class="row" style="margin-top:10px">
          <button class="btn brass" id="su-import" ${state.setup.parsed ? '' : 'disabled'}>${L('استيراد المنتجات', 'Import Products')}</button>
        </div>
      </div>
      <div class="row setup-nav" style="margin-top:14px">
        <button class="btn line" id="su-back">${L('رجوع', 'Back')}</button>
        <button class="btn line grow" id="su-skip">${L('تخطي الآن', 'Skip for Now')}</button>
      </div>`;
  } else {
    body = `${head(L('احتفظ بنسخة آمنة', 'Keep a safe copy'), L('احتفظ بنسخة من بيانات سوبرماركتك في مكان آمن. يساعدك هذا على استعادة مبيعاتك ومخزونك إذا توقف جهازك عن العمل.', 'Keep a copy of your supermarket data somewhere safe. This helps you recover your sales and inventory if your computer stops working.'))}
      <div class="card">
        <p class="backup-last" id="su-backup-last">${backupStatusText()}</p>
        <button class="btn" id="su-backup">${L('إنشاء نسخة احتياطية', 'Create Backup')}</button>
        <p class="muted" style="font-size:12px;margin-top:8px">${L('يمكنك اختيار مجلد USB أو أي مجلد آمن عند الحفظ.', 'You can choose a USB drive or any safe folder when saving.')}</p>
      </div>
      <div class="err" id="su-err" hidden></div>
      <div class="row setup-nav" style="margin-top:14px">
        <button class="btn line" id="su-back">${L('رجوع', 'Back')}</button>
        <button class="btn brass grow" id="su-finish">${L('إنهاء الإعداد', 'Finish Setup')}</button>
      </div>`;
  }

  $app.innerHTML = `
    <div class="onboard-wrap">
      <div class="onboard setup-wizard">
        <img class="onboard-logo" src="/brand/social/sns-pos-stacked-800x470.png" alt="SnS POS" width="200" height="118">
        ${body}
        <div class="ob-foot">
          <button type="button" class="ghost" id="su-lang">${t('lang')}</button>
          <button type="button" class="ghost" id="su-logout">${t('logout')}</button>
        </div>
      </div>
    </div>`;

  const showErr = (id, message) => {
    const box = document.getElementById(id);
    if (box) { box.textContent = message; box.hidden = false; }
    else toast(message, true);
  };
  const go = (next) => { state.setup.step = next; render(); };
  const errText = (e) => e?.message || friendlyMessage('generic', state.lang);

  document.getElementById('su-lang')?.addEventListener('click', () => {
    state.lang = state.lang === 'ar' ? 'en' : state.lang === 'en' ? 'bn' : state.lang === 'bn' ? 'ur' : 'ar';
    localStorage.setItem('pos_lang', state.lang);
    render();
  });
  document.getElementById('su-logout')?.addEventListener('click', async () => {
    try { await api('POST', '/api/logout'); } catch { /* ignore */ }
    localStorage.removeItem(csrfKey); localStorage.removeItem(logoKey); localStorage.removeItem(draftKey);
    try { recovery?.clear(); } catch { /* ignore */ }
    location.reload();
  });
  document.getElementById('su-start')?.addEventListener('click', () => go('business'));
  document.getElementById('su-new')?.addEventListener('click', () => go('business'));
  document.getElementById('su-back')?.addEventListener('click', () => {
    if (step === 'business') go('welcome');
    else if (step === 'money') go('business');
    else if (step === 'printer') go('money');
    else if (step === 'products') go('printer');
    else if (step === 'backup') go('products');
  });

  if (step === 'welcome') {
    document.getElementById('su-restore')?.addEventListener('click', () => document.getElementById('su-restore-file')?.click());
    document.getElementById('su-restore-file')?.addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      let data;
      try { data = JSON.parse(await file.text()); } catch { return showErr('su-err', L('هذا الملف ليس نسخة احتياطية من SnS. اختر الملف الذي حفظته سابقاً.', 'That file is not a SnS backup. Choose the backup file you saved earlier.')); }
      const verified = readBackupData(data);
      if (!verified) return showErr('su-err', L('هذا الملف ليس نسخة احتياطية من SnS. اختر الملف الذي حفظته سابقاً.', 'That file is not a SnS backup. Choose the backup file you saved earlier.'));
      confirmRestore(data, verified, async () => {
        try { await api('POST', '/api/onboarding', {}); } catch { /* restore already finished */ }
        state.needsOnboarding = false;
        state.setup = null;
        state.loaded = {}; state.dashboard = null; state.report = null; state.sales = [];
        await loadData();
        state.dataReady = true;
        render();
        toast(L('تمت استعادة سوبرماركتك بنجاح.', 'Your supermarket was restored successfully.'));
      });
    });
  }

  if (step === 'business') {
    document.getElementById('su-next')?.addEventListener('click', async () => {
      const name = document.getElementById('su-name').value.trim();
      if (!name) return showErr('su-err', L('اكتب اسم المتجر للمتابعة.', 'Enter your store name to continue.'));
      const button = document.getElementById('su-next');
      button.disabled = true;
      try {
        const res = await api('PUT', '/api/settings', {
          seller: {
            name, vat: document.getElementById('su-vat').value.trim(),
            city: document.getElementById('su-city').value.trim(),
            address: document.getElementById('su-addr').value.trim(),
          },
          store: { phone: document.getElementById('su-phone').value.trim() },
        });
        state.settings = applyLocalLogo(res.settings);
        go('money');
      } catch (e) { showErr('su-err', errText(e)); button.disabled = false; }
    });
  }

  if (step === 'money') {
    document.getElementById('su-lang-ar')?.addEventListener('click', () => { state.lang = 'ar'; localStorage.setItem('pos_lang', 'ar'); render(); });
    document.getElementById('su-lang-en')?.addEventListener('click', () => { state.lang = 'en'; localStorage.setItem('pos_lang', 'en'); render(); });
    document.getElementById('su-lang-bn')?.addEventListener('click', () => { state.lang = 'bn'; localStorage.setItem('pos_lang', 'bn'); render(); });
    document.getElementById('su-lang-ur')?.addEventListener('click', () => { state.lang = 'ur'; localStorage.setItem('pos_lang', 'ur'); render(); });
    document.getElementById('su-next')?.addEventListener('click', async () => {
      const button = document.getElementById('su-next');
      button.disabled = true;
      try {
        const rate = Number(document.getElementById('su-vat-rate').value);
        const res = await api('PUT', '/api/settings', {
          store: {
            currency: document.getElementById('su-currency').value,
            vat_rate: Number.isFinite(rate) ? Math.max(0, Math.min(100, Math.round(rate))) : 15,
          },
        });
        state.settings = applyLocalLogo(res.settings);
        go('printer');
      } catch (e) { showErr('su-err', errText(e)); button.disabled = false; }
    });
  }

  if (step === 'printer') {
    const netWrap = document.getElementById('su-pr-net');
    const syncTransport = () => { if (netWrap) netWrap.hidden = document.getElementById('su-pr-transport')?.value === 'browser'; };
    document.getElementById('su-pr-transport')?.addEventListener('change', syncTransport);
    syncTransport();
    document.getElementById('su-pr-add')?.addEventListener('click', async () => {
      const button = document.getElementById('su-pr-add');
      const transport = document.getElementById('su-pr-transport').value;
      const host = document.getElementById('su-pr-host').value.trim();
      if (transport !== 'browser' && !host) return showErr('su-pr-err', L('اكتب عنوان الطابعة، مثال: 192.168.1.50', 'Enter the printer address, for example 192.168.1.50'));
      button.disabled = true;
      try {
        await api('POST', '/api/printers', {
          name: document.getElementById('su-pr-name').value.trim() || L('طابعة الكاشير', 'Receipt printer'),
          transport, host: transport === 'browser' ? '' : host,
          port: transport === 'browser' ? 0 : Number(document.getElementById('su-pr-port').value) || 9100,
          manufacturer: 'Generic ESC/POS', model: '', branch_id: state.branches.find((b) => b.active !== 0)?.id || state.branchId || 1,
          terminal: '', paper_width: document.getElementById('su-pr-paper').value, copies: 1,
          autocut: true, encoding: 'cp1256', arabic: true, drawer: false, is_default: true, enabled: true,
        });
        toast(L('تم حفظ الطابعة.', 'Printer saved.'));
        render();
      } catch (e) { showErr('su-pr-err', errText(e)); button.disabled = false; }
    });
    document.querySelectorAll('[data-su-test]').forEach((b) => b.addEventListener('click', async () => {
      const p = (state.printers || []).find((x) => x.id === Number(b.dataset.suTest));
      if (!p) return;
      if (p.transport === 'browser') { toast(L('ستفتح نافذة الطباعة العادية عند بيع أول منتج.', 'The normal print window opens when you make your first sale.')); return; }
      if (!printing) { toast(L('الطباعة غير جاهزة الآن. حاول مرة أخرى.', 'Printing is not ready yet. Please try again.'), true); return; }
      b.disabled = true;
      try {
        const res = await printing.testReceipt(p);
        if (res?.cancelled) { b.disabled = false; return; }
        toast(res?.ok ? L('تمت طباعة إيصال الاختبار.', 'Test receipt printed.') : (res?.error || L('تعذر الوصول إلى الطابعة. تأكد من تشغيلها واتصالها ثم حاول مرة أخرى.', `We couldn't reach your receipt printer. Check that it is on and connected, then try again.`)), !res?.ok);
      } catch { toast(L('تعذر الوصول إلى الطابعة. تأكد من تشغيلها واتصالها ثم حاول مرة أخرى.', `We couldn't reach your receipt printer. Check that it is on and connected, then try again.`), true); }
      b.disabled = false;
    }));
    document.getElementById('su-next')?.addEventListener('click', () => go('products'));
  }

  if (step === 'products') {
    document.getElementById('su-import-file')?.addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        const parsed = parseProductRows(await file.text(), { vatIncluded: state.settings.store?.vat_included !== false });
        if (!parsed.products.length) {
          state.setup.parsed = null; state.setup.previewHtml = '';
          document.getElementById('su-preview').innerHTML = '';
          document.getElementById('su-import').disabled = true;
          return showErr('su-err', L('لم نجد منتجات في هذا الملف. تأكد أن الصف الأول يحتوي على أسماء الأعمدة مثل Product و Price.', 'We could not find products in this file. Check that the first row has column names such as Product and Price.'));
        }
        state.setup.parsed = parsed.products;
        state.setup.previewHtml = `<div class="card" style="margin:8px 0"><b>${L('جاهز للاستيراد', 'Ready to import')}</b>
          <div class="muted">${L('عدد المنتجات', 'Products')}: ${parsed.products.length}${parsed.skipped ? ` · ${L('صفوف تم تخطيها', 'rows skipped')}: ${parsed.skipped}` : ''}</div>
          <div class="muted">${parsed.products.slice(0, 5).map((p) => esc(ar ? p.name_ar : p.name_en)).join(' · ')}</div></div>`;
        document.getElementById('su-preview').innerHTML = state.setup.previewHtml;
        document.getElementById('su-err').hidden = true;
        document.getElementById('su-import').disabled = false;
      } catch {
        showErr('su-err', L('تعذر قراءة هذا الملف. تأكد أنه ملف CSV أو TSV ثم حاول مرة أخرى.', 'We could not read this file. Check that it is a CSV or TSV file and try again.'));
      }
    });
    document.getElementById('su-import')?.addEventListener('click', async () => {
      const products = state.setup.parsed;
      if (!products || !products.length) return;
      const button = document.getElementById('su-import');
      button.disabled = true; button.textContent = L('جار الاستيراد...', 'Importing...');
      try {
        const CHUNK = 1500;
        let inserted = 0, updated = 0;
        for (let i = 0; i < products.length; i += CHUNK) {
          const res = await api('POST', '/api/products/import', { products: products.slice(i, i + CHUNK), branch_id: state.branchId, replace_stock: false });
          inserted += res.inserted || 0; updated += res.updated || 0;
        }
        state.setup.parsed = null; state.setup.previewHtml = '';
        await loadData();
        toast(L(`تم استيراد المنتجات بنجاح. جديد: ${inserted}، محدّث: ${updated}`, `Products imported successfully. New: ${inserted}, updated: ${updated}`));
        go('backup');
      } catch (e) { showErr('su-err', errText(e)); button.disabled = false; button.textContent = L('استيراد المنتجات', 'Import Products'); }
    });
    document.getElementById('su-skip')?.addEventListener('click', () => go('backup'));
  }

  if (step === 'backup') {
    document.getElementById('su-backup')?.addEventListener('click', async () => {
      const button = document.getElementById('su-backup');
      button.disabled = true;
      try {
        const data = await api('GET', '/api/backup');
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        downloadBlob(blob, `sns-backup-${todayStr()}.json`);
        backupDone();
        const last = document.getElementById('su-backup-last');
        if (last) last.textContent = backupStatusText();
        toast(L('تم إنشاء نسختك الاحتياطية بنجاح.', 'Your backup was created successfully.'));
      } catch {
        showErr('su-err', L('تعذر إكمال نسختك الاحتياطية. مبيعاتك الحالية محفوظة. تأكد من توفر مساحة كافية وحاول مرة أخرى.', "We couldn't complete your backup. Your current sales are still saved. Check that you have enough storage space and try again."));
      }
      button.disabled = false;
    });
    document.getElementById('su-finish')?.addEventListener('click', async () => {
      const button = document.getElementById('su-finish');
      button.disabled = true;
      try {
        await api('POST', '/api/onboarding', {});
        state.needsOnboarding = false;
        state.setup = null;
        state.loaded = {}; state.dashboard = null; state.report = null;
        await loadData();
        state.dataReady = true;
        render();
        toast(L('أنت جاهز للبيع.', "You're ready to sell."));
        maybeShowDesktopPrompt();
      } catch (e) { showErr('su-err', errText(e)); button.disabled = false; }
    });
  }
}

// ---------- advanced settings and diagnostics (owner or technician only) ----------
function viewAdvanced() {
  if (!can('settings.manage')) {
    return `<div class="page-head"><h1>${setupText('إعدادات متقدمة', 'Advanced Settings')}</h1></div>
      <div class="card"><p class="muted">${setupText('هذه الصفحة متاحة لصاحب المتجر فقط.', 'This page is available to the store owner only.')}</p></div>`;
  }
  const L = setupText;
  const online = state.internetOnline;
  const pending = (window.snsAndroid && window.__snsRuntime?.sqlite)
    ? Math.max(0, Number(window.__snsRuntime.sqlite.exec('SELECT COUNT(*) AS n FROM sales').toArray()[0]?.n) || 0) - Number(localStorage.getItem('pos_last_synced_sales') || 0)
    : pendingCount();
  const agent = printersUI?.agentState?.() || { checked: false, ok: false };
  const sub = state.subscription || {};
  const androidInfo = (() => {
    if (window.snsDesktop?.platform !== 'android') return null;
    let device = {};
    try { device = JSON.parse(window.snsAndroid?.deviceInfo?.() || '{}'); } catch { device = {}; }
    let bootError = '';
    try { bootError = localStorage.getItem('pos_android_boot_error') || ''; } catch { /* ignore */ }
    return { device, bootError };
  })();
  const diag = [
    `app_version: ${APP_VERSION}`,
    ...(androidInfo ? [
      `android_device: ${[androidInfo.device.brand, androidInfo.device.model].filter(Boolean).join(' ') || '-'} (sdk ${androidInfo.device.sdk || '-'})`,
      `android_local_error: ${androidInfo.bootError || '-'}`,
      `android_cloud_error: ${state.cloudInfo?.error || '-'}`,
    ] : []),
    `online: ${online}`,
    `pending_sales: ${pending}`,
    `store: ${tenantSlug || 'default'}`,
    `user_role: ${state.user?.role || 'owner'}`,
    `subscription_plan: ${sub.plan || '-'}`,
    `subscription_expired: ${!!sub.expired}`,
    `printer_agent: ${agent.checked ? (agent.ok ? 'connected' : 'not connected') : 'not checked'}`,
    `printer_agent_url: ${agent.url || '-'}`,
    `service_worker: ${navigator.serviceWorker?.controller ? 'active' : 'none'}`,
    `last_backup: ${state.lastBackupAt || '-'}`,
    `browser: ${navigator.userAgent}`,
  ].join('\n');
  return `<div class="page-head"><h1>${L('إعدادات متقدمة', 'Advanced Settings')}</h1></div>
    <p class="muted">${L('هذه الصفحة للمسؤول أو الفني. لا تحتاجها للبيع اليومي.', 'This page is for the owner or technician. You do not need it for daily sales.')}</p>
    <div class="card">
      <h2>${L('حالة النظام', 'System status')}</h2>
      <div class="adv-rows">
        <div><span>${L('الاتصال', 'Connection')}</span><b>${online ? L('متصل بالإنترنت', 'Connected to the internet') : L('أنت تعمل دون إنترنت. يمكنك متابعة البيع.', 'Working offline. You can keep selling.')}</b></div>
        <div><span>${L('المبيعات بانتظار الإرسال', 'Sales waiting to sync')}</span><b>${pending}</b></div>
        <div><span>${L('المزامنة', 'Sync')}</span><b>${pending ? L('جار تحديث لوحة التحكم عبر الإنترنت.', 'Updating your online dashboard.') : L('كل شيء محدّث.', 'Everything is up to date.')}</b></div>
        <div><span>${L('الاشتراك', 'Subscription')}</span><b>${sub.expired ? L('تعذر التحقق من الاشتراك. تحقق من الاتصال أو تواصل مع الدعم.', "We couldn't verify your subscription right now. Check your internet connection or contact support.") : L('الاشتراك ساري.', 'Subscription is active.')}</b></div>
        <div><span>${L('طابعة الإيصالات', 'Receipt printer')}</span><b>${agent.checked && agent.ok ? L('الطابعة متصلة.', 'Printer connection is ready.') : L('لم يتم تأكيد الاتصال بالطابعة.', 'Printer connection is not confirmed.')}</b></div>
      </div>
      <div class="row" style="margin-top:12px;gap:8px;flex-wrap:wrap">
        <button class="btn" id="adv-update">${L('التحقق من التحديثات', 'Check for Updates')}</button>
        <button class="btn line" id="adv-settings">${L('فتح إعدادات المتجر', 'Open Store Settings')}</button>
      </div>
    </div>
    <div class="card">
      <h2>${L('التشخيص المفصل', 'Detailed diagnostics')}</h2>
      <p class="muted">${L('معلومات تقنية للدعم والفني فقط.', 'Technical information for support and technicians only.')}</p>
      <button class="btn line" id="adv-diag-toggle">${state.showDiagnostics ? L('إخفاء التشخيص', 'Hide Diagnostics') : L('إظهار التشخيص', 'Show Diagnostics')}</button>
      <pre id="adv-diag" class="adv-diag" dir="ltr" ${state.showDiagnostics ? '' : 'hidden'}>${esc(diag)}</pre>
    </div>
    <p class="muted" style="font-size:12px">${L(`إصدار التطبيق ${APP_VERSION}`, `App version ${APP_VERSION}`)}</p>`;
}
function wireAdvanced() {
  if (!can('settings.manage')) return;
  if (window.snsDesktop) checkInternetStatus().then((online) => {
    if (online === state.internetOnline) return;
    state.internetOnline = online;
    if (state.view === 'advanced') render();
  }).catch(() => {});
  document.getElementById('adv-settings')?.addEventListener('click', () => { state.view = 'settings'; render(); });
  document.getElementById('adv-diag-toggle')?.addEventListener('click', () => {
    state.showDiagnostics = !state.showDiagnostics;
    render();
  });
  document.getElementById('adv-update')?.addEventListener('click', async () => {
    const button = document.getElementById('adv-update');
    button.disabled = true;
    button.textContent = setupText('جار التحقق من التحديثات...', 'Checking for updates...');
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      await reg?.update();
    } catch { /* offline update check is silent */ }
    setTimeout(() => location.reload(), 700);
  });
}

function render() {
  document.documentElement.lang = state.lang;
  document.documentElement.dir = state.lang === 'ar' || state.lang === 'ur' ? 'rtl' : 'ltr';
  document.body.classList.remove('pos-screen-open');
  document.body.classList.remove('pos-sheet-open');
  if (!state.authed) { renderAuth(); return; }
  if (state.needsOnboarding) { renderOnboarding(); return; }
  if (!state.dataReady) { renderSkeleton(); return; }
  const featureOf = {
    dashboard: 'dashboard', reports: 'dashboard', insights: 'dashboard', pos: 'pos', inventory: 'inventory', products: 'inventory',
    sales: 'sales', customers: 'sales', suppliers: 'sales', purchases: 'sales', expenses: 'sales', cash: 'sales',
    employees: 'settings', branches: 'settings', settings: 'settings',
  };
  // Online dashboard sections follow the switches the platform admin set for this store.
  const onlineTabs = [];
  if (onlineOpt('totals') || onlineOpt('sales_table') || onlineOpt('employees') || onlineOpt('smart')) onlineTabs.push('dashboard');
  if (onlineOpt('sales_table')) onlineTabs.push('sales');
  if (onlineOpt('reports')) onlineTabs.push('reports');
  if (onlineOpt('smart')) onlineTabs.push('insights');
  const onlineEmployee = state.onlineReadOnly && !!state.user?.employeeId;
  const allowed = (id) => state.onlineReadOnly
    ? (!onlineEmployee && onlineTabs.includes(id))
    : (!state.features || state.features.includes(featureOf[id]));
  const groups = [
    ['nav_sales_group', ['dashboard', 'pos', 'sales', 'customers']],
    ['nav_stock_group', ['inventory', 'purchases', 'suppliers']],
    ['nav_money_group', ['cash', 'expenses', 'reports', 'insights']],
    ['nav_admin_group', ['employees', 'branches', 'settings', 'advanced']],
  ].map(([title, ids]) => [title, ids.filter((id) => allowed(id) && !siteConfig.menu.hidden.includes(id) && (id !== 'insights' || can('reports.view')) && (id !== 'advanced' || can('settings.manage')))])
    .filter(([title, ids]) => ids.length && !siteConfig.menu.hidden.includes(title));
  const labels = {
    dashboard: t('dashboard'), pos: t('pos'), sales: t('sales'), customers: t('customers'),
    inventory: t('inventory'), purchases: t('purchases'), suppliers: t('suppliers'),
    cash: t('cash_register'), expenses: t('expenses'), reports: t('reports'), insights: state.lang === 'ar' ? 'المركز الذكي' : state.lang === 'bn' ? 'স্মার্ট সেন্টার' : state.lang === 'ur' ? 'سمارٹ سینٹر' : 'Smart Center',
    employees: t('employees'), branches: t('branches'), settings: t('settings'),
    advanced: state.lang === 'ar' ? 'إعدادات متقدمة' : state.lang === 'bn' ? 'অ্যাডভান্সড সেটিংস' : state.lang === 'ur' ? 'اعلیٰ ترتیبات' : 'Advanced Settings',
  };
  const visibleTabs = groups.flatMap(([, ids]) => ids);
  if (!visibleTabs.includes(state.view)) state.view = visibleTabs[0] || 'none';
  if (state.view !== 'pos') state.posSheet = false;
  document.body.classList.toggle('pos-screen-open', state.view === 'pos');
  document.body.classList.toggle('pos-sheet-open', state.view === 'pos' && !!state.posSheet);
  const nav = groups.map(([title, ids]) => `<div class="side-group">
      <div class="side-title">${esc(t(title))}</div>
      ${ids.map((id) => `<button data-view="${id}" aria-current="${state.view === id}">${esc(labels[id])}</button>`).join('')}
    </div>`).join('');
  const branchPicker = state.branches.length > 1 ? `<select id="branch-pick" class="branch-pick" aria-label="${t('branches')}">${
    state.branches.filter((b) => b.active !== 0).map((b) => `<option value="${b.id}"${b.id === state.branchId ? ' selected' : ''}>${esc(b.name)}</option>`).join('')}</select>` : '';
  $app.innerHTML = `
    <div class="app-shell${state.sidebarHidden && state.view === 'pos' ? ' side-collapsed' : ''}">
      <aside class="sidebar" id="sidebar">
        <div class="side-brand"><img class="side-logo" src="/brand/social/sns-pos-sidebar-dark-1700x780.png" alt="SnS POS" width="918" height="565"></div>
        <nav class="side-nav">${nav}</nav>
        <div class="side-foot">
          ${state.onlineReadOnly ? '' : branchPicker}
          <span class="who">${esc(state.user?.name || '')}</span>
          ${state.onlineReadOnly ? '' : `<button class="ghost quick-launch" id="quick-btn">${t('quick_actions')} <kbd>Ctrl K</kbd></button>`}
          ${state.onlineReadOnly ? '' : (alertsUI ? alertsUI.bellHtml() : '')}
          <button class="ghost" id="lang-btn">${t('lang')}</button>
          <button class="ghost" id="logout-btn" title="${state.lang === 'ar' ? 'خروج أو تبديل المستخدم' : state.lang === 'bn' ? 'সাইন আউট বা ব্যবহারকারী পরিবর্তন' : state.lang === 'ur' ? 'سائن آؤٹ یا صارف تبدیل' : 'Sign out or switch user'}">${t('logout')} / ${state.lang === 'ar' ? 'تبديل' : state.lang === 'bn' ? 'পরিবর্তন' : state.lang === 'ur' ? 'تبدیل' : 'Switch'}</button>
        </div>
      </aside>
      <div class="side-scrim" id="side-scrim"></div>
      <div class="workspace">
        <header class="mobile-bar">
          <button class="ghost" id="side-toggle">${t('nav_menu')}</button>
          <div class="brand"><img class="side-mark" src="/brand/app-icon.svg" alt="SnS POS" width="28" height="28"></div>
          <span class="who">${esc(state.user?.name || '')}</span>
        </header>
        <main>${renderView()}</main>
      </div>
    </div>`;
  document.getElementById('side-toggle')?.addEventListener('click', () => {
    document.getElementById('sidebar')?.classList.add('open');
    document.getElementById('side-scrim')?.classList.add('show');
  });
  const closeDrawer = () => {
    document.getElementById('sidebar')?.classList.remove('open');
    document.getElementById('side-scrim')?.classList.remove('show');
    document.getElementById('pos-side-toggle')?.setAttribute('aria-pressed', 'false');
  };
  document.getElementById('side-scrim')?.addEventListener('click', closeDrawer);
  $app.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
    state.view = b.dataset.view;
    if (state.view === 'pos') state.focusScan = true;
    closeDrawer();
    render();
  }));
  const picker = document.getElementById('branch-pick');
  if (picker) picker.addEventListener('change', async () => {
    state.branchId = Number(picker.value);
    state.loaded = {}; state.dashboard = null;
    await loadData();
    render();
  });
  document.getElementById('quick-btn')?.addEventListener('click', openQuickPalette);
  document.getElementById('lang-btn').addEventListener('click', () => {
    state.lang = state.lang === 'ar' ? 'en' : state.lang === 'en' ? 'bn' : state.lang === 'bn' ? 'ur' : 'ar';
    localStorage.setItem('pos_lang', state.lang);
    render();
  });
  document.getElementById('logout-btn').addEventListener('click', async () => {
    try { await api('POST', '/api/logout'); } catch { /* ignore */ }
    // Signing out removes this store's saved online copy from this device.
    if (state.onlineReadOnly && onlineOpt('offline_cache')) await clearCloudCache(cloudScope());
    navigator.serviceWorker?.controller?.postMessage('clear-api'); state.authed = false; state.csrf = null; localStorage.removeItem(csrfKey); localStorage.removeItem(logoKey);
    // A signed-out user must not leave an open cart for the next user.
    try { localStorage.removeItem(draftKey); recovery?.clear(); } catch { /* ignore */ }
    location.reload();
  });
}
function renderView() {
  if (state.onlineReadOnly && state.user?.employeeId)
    return `<div class="card"><h2>${state.lang === 'ar' ? 'المبيعات لصاحب المتجر فقط' : state.lang === 'bn' ? 'বিক্রয় শুধুমাত্র স্টোর মালিকের জন্য' : state.lang === 'ur' ? 'فروخت صرف اسٹور مالک کے لیے' : 'Sales are for the store owner only'}</h2><p class="muted">${state.lang === 'ar' ? 'سجّل الدخول بحساب صاحب المتجر لعرض المبيعات.' : state.lang === 'bn' ? 'বিক্রয় দেখতে স্টোর মালিক অ্যাকাউন্ট দিয়ে সাইন ইন করুন।' : state.lang === 'ur' ? 'فروخت دیکھنے کے لیے اسٹور مالک اکاؤنٹ سے سائن ان کریں۔' : 'Sign in with the store owner account to see sales.'}</p></div>`;
  if (state.view === 'none')
    return `<div class="card"><h2>${state.lang === 'ar' ? 'لا توجد أقسام مفعّلة' : state.lang === 'bn' ? 'কোনো বিভাগ সক্রিয় নেই' : state.lang === 'ur' ? 'کوئی سیکشن فعال نہیں' : 'No sections enabled'}</h2><p class="muted">${state.lang === 'ar' ? 'تواصل مع مالك المنصة لتفعيل الأقسام.' : state.lang === 'bn' ? 'এই স্টোরের জন্য বিভাগ সক্রিয় করতে প্ল্যাটফর্ম মালিকের সাথে যোগাযোগ করুন।' : state.lang === 'ur' ? 'اس اسٹور کے لیے سیکشن فعال کروانے کے لیے پلیٹ فارم مالک سے رابطہ کریں۔' : 'Contact the platform owner to enable sections for this store.'}</p></div>`;
  if (state.onlineReadOnly) {
    if (state.view === 'sales') return viewCloudSales();
    if (state.view === 'reports') return viewReportsPro();
    if (state.view === 'insights') return viewCloudSmart();
    return viewCloudDashboard();
  }
  if (state.view === 'pos') return viewPos();
  if (state.view === 'inventory' || state.view === 'products') return viewInventory();
  if (state.view === 'sales') return viewSales();
  if (state.view === 'reports') return viewReportsPro();
  if (state.view === 'insights') return smart().viewSmart();
  if (state.view === 'dashboard') return viewDashboard();
  if (state.view === 'customers') return viewCustomers();
  if (state.view === 'suppliers') return viewSuppliers();
  if (state.view === 'purchases') return viewPurchases();
  if (state.view === 'expenses') return viewExpenses();
  if (state.view === 'cash') return viewCash();
  if (state.view === 'employees') return viewEmployees();
  if (state.view === 'branches') return viewBranches();
  if (state.view === 'advanced') return viewAdvanced();
  return viewSettings();
}

// Check while the app stays open so it shows the lock at 3 days without waiting
// for the next click. The local server also blocks every API call after 3 days.
function watchLicenceLock() {
  if (!window.snsDesktop || window.__snsLicenceWatch) return;
  window.__snsLicenceWatch = setInterval(async () => {
    if (!state.authed || document.getElementById('ll-form')) return;
    try {
      const res = await fetch('/local-licence/status', { cache: 'no-store' });
      if (!res.ok) return;
      const info = await res.json();
      if (info.locked) {
        state.authed = false; state.dataReady = false;
        try { closeModal(); } catch { /* ignore */ }
        renderLicenceLock();
      }
    } catch { /* ignore */ }
  }, 60_000);
}
// 3-day online sign-in lock: shown after 72 hours without an online owner sign-in.
function renderLicenceLock(force = false) {
  // Background API calls can hit the lock at the same time. Do not wipe a form
  // that is already on screen unless the user asked to redraw it.
  if (!force && document.getElementById('ll-form')) return;
  const ar = state.lang === 'ar';
  let lockEmail = '';
  try { lockEmail = localStorage.getItem('pos_login_email') || ''; } catch { /* ignore */ }
  lockEmail = (state.cloudInfo && state.cloudInfo.email) || lockEmail;
  $app.innerHTML = `
    <div class="login-wrap"><div class="login-box">
      <img class="login-logo" src="/brand/social/sns-pos-primary-horizontal-trim.png" alt="SnS POS" width="938" height="585">
      <h1>${setupText('تسجيل الدخول عبر الإنترنت مطلوب', 'Online sign-in needed')}</h1>
      <p class="muted">${setupText('مرّ أكثر من ثلاثة أيام منذ آخر تسجيل دخول عبر الإنترنت. اتصل بالإنترنت ثم سجّل الدخول للمتابعة.', 'More than three days have passed since the last online sign-in. Connect to the internet, then sign in to continue.')}</p>
      <div class="err" id="ll-err" hidden></div>
      <form id="ll-form">
        <input type="email" id="ll-email" autocomplete="email" dir="ltr" placeholder="${setupText('البريد الإلكتروني', 'Email')}" value="${esc(lockEmail)}" required>
        <input type="password" id="ll-pass" autocomplete="current-password" placeholder="${setupText('كلمة المرور', 'Password')}" required>
        <button class="btn brass" style="width:100%">${setupText('تسجيل الدخول والمتابعة', 'Sign in and continue')}</button>
      </form>
      <p style="margin-top:12px"><button type="button" class="btn line sm" id="ll-lang">${ar ? 'English' : 'العربية'}</button></p>
    </div></div>`;
  document.getElementById('ll-lang')?.addEventListener('click', () => {
    state.lang = state.lang === 'ar' ? 'en' : state.lang === 'en' ? 'bn' : state.lang === 'bn' ? 'ur' : 'ar';
    localStorage.setItem('pos_lang', state.lang);
    renderLicenceLock(true);
  });
  document.getElementById('ll-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const err = document.getElementById('ll-err');
    err.hidden = true;
    const button = event.target.querySelector('button');
    button.disabled = true;
    try {
      const res = await fetch('/local-licence/unlock', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identifier: document.getElementById('ll-email').value.trim(), password: document.getElementById('ll-pass').value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const code = data.error?.code || '';
        err.textContent = code === 'offline'
          ? (setupText('لا يوجد اتصال بالإنترنت. اتصل بالإنترنت ثم حاول مرة أخرى.', 'No internet connection. Connect to the internet and try again.'))
          : code === 'bad_credentials'
            ? (setupText('البريد الإلكتروني أو كلمة المرور غير صحيحة.', 'Email or password is not correct.'))
            : code === 'slow_down'
              ? (setupText('محاولات كثيرة. انتظر بضع دقائق وحاول مرة أخرى.', 'Too many tries. Wait a few minutes and try again.'))
              : (setupText('تعذر التحقق الآن. حاول مرة أخرى بعد قليل.', 'Could not check now. Try again in a moment.'));
        err.hidden = false;
        button.disabled = false;
        return;
      }
      if (data.csrf) { state.csrf = data.csrf; localStorage.setItem(csrfKey, data.csrf); }
      location.reload();
    } catch {
      err.textContent = setupText('لا يوجد اتصال بالإنترنت. اتصل بالإنترنت ثم حاول مرة أخرى.', 'No internet connection. Connect to the internet and try again.');
      err.hidden = false; button.disabled = false;
    }
  });
}

// Shown when the app cannot start, instead of a blank or loading screen.
function renderBootFailure(detail = '', android = false) {
  const ar = state.lang === 'ar';
  let webview = '';
  try { webview = (navigator.userAgent || '').match(/Chrome\/[\d.]+/)?.[0] || ''; } catch { /* ignore */ }
  $app.innerHTML = `
    <div class="login-wrap"><div class="login-box">
      <img class="login-logo" src="/brand/social/sns-pos-primary-horizontal-trim.png" alt="SnS POS" width="938" height="585">
      <h1>${setupText('تعذر تشغيل التطبيق', 'The app could not start')}</h1>
      <p class="muted">${android
        ? (setupText('تعذر تشغيل قاعدة البيانات المحلية على هذا الجهاز.', 'The local database could not start on this device.'))
        : (setupText('حدث خطأ أثناء تحميل التطبيق.', 'An error happened while the app was loading.'))}</p>
      <div class="err" style="word-break:break-word">${esc(detail || (setupText('خطأ غير معروف', 'Unknown error')))}</div>
      ${webview || android ? `<p class="muted" style="font-size:12px" dir="ltr">${esc([webview, android ? 'Android WebView' : ''].filter(Boolean).join(' · '))}</p>` : ''}
      <button class="btn brass" id="boot-retry" style="width:100%">${setupText('إعادة المحاولة', 'Try again')}</button>
    </div></div>`;
  document.getElementById('boot-retry')?.addEventListener('click', () => location.reload());
}

// ---------- auth ----------
function renderAuth() {
  const enrol = state.needsEnrolment;
  const desktop = !!window.snsDesktop;
  const android = window.snsDesktop?.platform === 'android';
  const readSaved = (key) => { try { return localStorage.getItem(key) || ''; } catch { return ''; } };
  const writeSaved = (key, value) => { try { if (value) localStorage.setItem(key, value); } catch { /* ignore */ } };
  const savedLink = (state.cloudInfo && (state.cloudInfo.url || '')) || readSaved('pos_login_link');
  const savedEmail = (state.cloudInfo && (state.cloudInfo.email || '')) || readSaved('pos_login_email');
  // Remember the last username too, so an employee finds their name after sign out.
  const savedIdent = readSaved('pos_login_ident') || savedEmail;
  const L = setupText;
  $app.innerHTML = `
    <div class="login-wrap"><div class="login-box">
      <img class="login-logo" src="/brand/social/sns-pos-primary-horizontal-trim.png" alt="SnS POS" width="938" height="585">
      <h1>${enrol ? L('تسجيل الدخول إلى المتجر', 'Sign in to your store') : t('login_title')}</h1>
      <p class="muted">${enrol ? L('استخدم حساب المتجر الذي أنشأه مسؤول المنصة. لا يوجد إنشاء حساب هنا.', 'Use the store account created by the platform admin. Accounts are not created here.') : t('login_sub')}</p>
      <div class="err" id="auth-err" hidden></div>
      <form id="auth-form">
        ${enrol ? `<input type="url" id="enrol-url" dir="ltr" placeholder="${L('رابط المتجر (https://.../s/store)', 'Store link (https://.../s/store)')}" value="${esc(savedLink)}" required>` : ''}
        ${!enrol && desktop ? `<input type="url" id="auth-url" dir="ltr" placeholder="${L('رابط المتجر (مطلوب إذا لم يكن الجهاز مربوطاً)', 'Store link (needed if this computer is not linked)')}" value="${esc(savedLink)}"${android ? ' required' : ''}>` : ''}
        <input type="${enrol ? 'email' : 'text'}" id="auth-ident" autocomplete="${enrol ? 'email' : 'username'}" dir="ltr" placeholder="${enrol ? t('email') : t('login_ident')}" value="${esc(enrol ? savedEmail : savedIdent)}"${enrol || android ? ' required' : ''}>
        <input type="password" id="auth-pass" autocomplete="current-password" placeholder="${enrol ? t('password') : t('password_or_pin')}" required>
        <button class="btn brass" style="width:100%">${enrol ? L('تسجيل الدخول ومتابعة', 'Sign in and continue') : t('login_title')}</button>
      </form>
      <p class="muted auth-hint">${enrol ? L('يحتاج هذا الجهاز إلى الإنترنت أول مرة. تُنشأ الحسابات من لوحة مسؤول المنصة فقط.', 'This computer needs the internet the first time. Only the platform admin creates accounts.') : t('login_hint')}</p>
      ${contactCard()}
    </div></div>`;
  document.getElementById('auth-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const ident = document.getElementById('auth-ident').value.trim();
    const secret = document.getElementById('auth-pass').value;
    const link = String((document.getElementById('enrol-url') || document.getElementById('auth-url'))?.value || '').trim();
    const err = document.getElementById('auth-err');
    if (android && (!link || !ident || !secret)) {
      err.textContent = setupText('أدخل رابط المتجر والبريد الإلكتروني وكلمة المرور.', 'Enter the store link, email and password.');
      err.hidden = false;
      return;
    }
    if (enrol) {
      const url = link;
      const button = event.target.querySelector('button');
      button.disabled = true;
      try {
        const res = await fetch('/local-cloud/enrol', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ url, email: ident, secret }),
        });
        const data = await res.json().catch(() => ({}));
        if (data.pending) {
          if (android) { writeSaved('pos_login_link', url); writeSaved('pos_login_email', ident); }
          writeSaved('pos_login_ident', ident);
          err.textContent = data.message || 'This new computer was sent to the platform admin for approval. After the admin accepts it, sign in again.'; err.hidden = false; button.disabled = false; return;
        }
        if (!res.ok) throw new Error(friendlyMessage({ code: data.error?.code, message: data.error?.message, status: res.status }, state.lang));
        if (android) { writeSaved('pos_login_link', url); writeSaved('pos_login_email', ident); }
        writeSaved('pos_login_ident', ident);
        if (data.csrf) { state.csrf = data.csrf; localStorage.setItem(csrfKey, data.csrf); }
        localStorage.removeItem(logoKey);
        location.reload();
      } catch (e) { err.textContent = e.message; err.hidden = false; button.disabled = false; }
      return;
    }
    try {
      const body = ident ? { identifier: ident, secret } : { password: secret };
      const res = await api('POST', '/api/login', body);
      // Keep the username shown next time, for the owner and employees alike.
      writeSaved('pos_login_ident', ident);
      if (android) {
        writeSaved('pos_login_link', link);
        if (ident.includes('@')) writeSaved('pos_login_email', ident);
      }
      state.csrf = res.csrf;
      localStorage.setItem(csrfKey, res.csrf); localStorage.removeItem(logoKey);
      state.authed = true;
      state.needsEnrolment = false;
      const session = await api('GET', '/api/state');
      state.needsOnboarding = !!session.needsOnboarding;
      state.onlineReadOnly = !!session.onlineReadOnly;
      state.onlineOptions = session.onlineOptions || state.onlineOptions;
      state.cloudSummaries = null; state.cloudOffline = false; state.cloudEmployee = '';
      state.subscription = session.subscription || state.subscription;
      state.user = session.user || state.user;
      state.branches = Array.isArray(session.branches) ? session.branches : state.branches;
      if (state.needsOnboarding) { await renderOnboarding(); return; }
      if (state.onlineReadOnly) {
        state.dataReady = true;
        state.view = 'dashboard';
        render();
        return;
      }
      await loadData();
      state.dataReady = true;
      render();
    } catch (e) {
      if (e && e.code === 'licence_locked') { renderLicenceLock(); return; }
      const relink = desktop ? link : '';
      if (e && e.code === 'bad_credentials' && ident.includes('@') && relink) {
        try {
          const res = await fetch('/local-cloud/relink', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ url: relink, email: ident, secret }),
          });
          const data = await res.json().catch(() => ({}));
          if (data.pending) {
            if (android) { writeSaved('pos_login_link', relink); writeSaved('pos_login_email', ident); }
            writeSaved('pos_login_ident', ident);
            err.textContent = data.message || 'This computer was sent to the platform admin for approval. After the admin accepts it, sign in again.';
            err.hidden = false;
            return;
          }
          if (!res.ok) throw new Error(friendlyMessage({ code: data.error?.code, message: data.error?.message, status: res.status }, state.lang));
          if (android) { writeSaved('pos_login_link', relink); writeSaved('pos_login_email', ident); }
          writeSaved('pos_login_ident', ident);
          if (data.csrf) { state.csrf = data.csrf; localStorage.setItem(csrfKey, data.csrf); }
          localStorage.removeItem(logoKey);
          location.reload();
          return;
        } catch (relinkError) {
          err.textContent = relinkError.message;
          err.hidden = false;
          return;
        }
      }
      err.textContent = e.message; err.hidden = false;
    }
  });
}

// ---------- POS ----------
function cartLineNet(l) {
  const unitNet = Math.round((Number(l.price) || 0) * (100 - (Number(l.discount) || 0)) / 100);
  return Math.round(unitNet * (Number(l.qty) || 0));
}
function cartSummary(cart, cartDiscount = 0, vatOn = true) {
  const gross = cart.reduce((sum, l) => sum + cartLineNet(l), 0);
  const discount = Math.max(0, Math.min(Number(cartDiscount) || 0, gross));
  const total = Math.max(0, gross - discount);
  const taxable = cart.reduce((sum, l) => sum + (vatOn && Number(l.tax ?? 15) > 0 ? cartLineNet(l) : 0), 0);
  const taxableAfter = gross > 0 ? taxable - Math.round((discount * taxable) / gross) : 0;
  const vat = Math.round((taxableAfter * 15) / 115);
  return { gross, discount, total, vat, net: total - vat };
}

function posProductName(p) {
  return state.lang === 'ar' ? (p.name_ar || p.name_en || '') : (p.name_en || p.name_ar || '');
}
// The handheld layout (small Sunmi phones and narrow browsers) uses one scan/search box.
function posPhone() {
  try { return window.innerWidth <= 760; } catch { return true; }
}
function tN(key, n) { return String(t(key)).replace('{n}', String(n)); }
function posCatParts(cat) {
  const c = String(cat || '').trim();
  const m = /^(.+?)\s*(?:\/|>)\s*(.+)$/.exec(c);
  return m ? { root: m[1].trim(), child: m[2].trim(), full: c } : { root: c, child: '', full: c };
}
function posCatMatch(pCat, selected) {
  if (!selected) return true;
  if (pCat === selected) return true;
  return pCat.startsWith(`${selected} / `) || pCat.startsWith(`${selected}>`) || pCat.startsWith(`${selected}/`) || pCat.startsWith(`${selected} >`);
}
// Weighted and measured items allow decimal quantities; counted items stay whole.
const WEIGHT_UNIT_RE = /(^|[^a-z])(kg|kgs?|kilogram|kilograms|g|gm|gram|grams|lb|lbs|oz|l|ltr|litre|liter|litres|liters|ml|mtr|meter|metre|m|cm)([^a-z]|$)|كجم|كيلو|كيلوغرام|كيلوجرام|جرام|غرام|لتر|مل|متر/i;
function isWeightUnit(unit) { return WEIGHT_UNIT_RE.test(String(unit || '')); }
function roundQty(q) { return Math.round((Number(q) || 0) * 1000) / 1000; }
function fmtQty(q) {
  const n = roundQty(q);
  return Number.isInteger(n) ? String(n) : String(n);
}
function qtyStepFor(l) { return isWeightUnit(l?.unit) ? 0.5 : 1; }
function normalizeQty(l, value) {
  const decimal = isWeightUnit(l?.unit);
  let q = Number(value);
  if (!Number.isFinite(q) || q <= 0) q = decimal ? 0.001 : 1;
  if (!decimal) q = Math.round(q);
  q = decimal ? roundQty(q) : Math.round(q);
  const min = decimal ? 0.001 : 1;
  return Math.max(min, Math.min(999, q));
}

function viewPos() {
  const vatOn = state.settings.store?.vat_enabled !== false;
  const activeProducts = state.products.filter((p) => p.active);
  const stats = state.posStats || { frequent: [], recent: [] };
  const frequentIds = (stats.frequent || []).map((x) => Number(x.id));
  const recentIds = (stats.recent || []).map((x) => Number(x.id));
  const favs = (state.posFavs || []).map(Number);
  const mode = state.posMode || 'all';
  const query = state.query.trim().toLowerCase();
  const adv = state.posAdv || {};
  const codeQ = String(adv.code || '').trim().toLowerCase();
  const supplierNames = new Map((state.suppliers || []).map((s) => [Number(s.id), s.name]));

  // Category tree built from existing category text ("Parent / Child" or "Parent > Child").
  const roots = new Map();
  for (const p of activeProducts) {
    const { root, child, full } = posCatParts(p.category);
    if (!root) continue;
    const info = roots.get(root) || { count: 0, children: new Map() };
    info.count += 1;
    if (child) info.children.set(full, (info.children.get(full) || 0) + 1);
    roots.set(root, info);
  }
  const rootNames = [...roots.keys()].sort((a, b) => a.localeCompare(b, state.lang === 'ar' ? 'ar' : 'en'));
  const units = [...new Set(activeProducts.map((p) => String(p.unit || '').trim()).filter(Boolean))].sort();
  const supplierIds = [...new Set(activeProducts.map((p) => Number(p.supplier_id) || 0).filter(Boolean))];

  let visible = activeProducts.filter((p) => {
    if (mode === 'frequent' && !frequentIds.includes(p.id)) return false;
    if (mode === 'recent' && !recentIds.includes(p.id)) return false;
    if (mode === 'favorites' && !favs.includes(p.id)) return false;
    if (mode === 'category' && !posCatMatch(String(p.category || ''), state.category)) return false;
    if (query && !`${p.name_ar || ''} ${p.name_en || ''} ${p.barcode || ''} ${p.sku || ''} ${p.variant_label || ''}`.toLowerCase().includes(query)) return false;
    if (codeQ && !`${p.sku || ''} ${p.barcode || ''} ${p.variant_label || ''} ${p.id}`.toLowerCase().includes(codeQ)) return false;
    if (adv.supplier && String(p.supplier_id || '') !== String(adv.supplier)) return false;
    if (adv.unit && String(p.unit || '').trim() !== String(adv.unit)) return false;
    if (state.posStock && state.posStock !== 'all') {
      if (state.posStock === 'out' ? p.stock > 0 : state.posStock === 'low' ? !(p.stock > 0 && p.stock <= p.low_stock) : !(p.stock > 0)) return false;
    }
    return true;
  });
  if (state.posSort === 'price') visible = visible.slice().sort((a, b) => a.price - b.price);
  else if (state.posSort === 'stock') visible = visible.slice().sort((a, b) => b.stock - a.stock);
  else if (state.posSort === 'name') {
    if (mode === 'frequent') visible = visible.slice().sort((a, b) => frequentIds.indexOf(a.id) - frequentIds.indexOf(b.id));
    else if (mode === 'recent') visible = visible.slice().sort((a, b) => recentIds.indexOf(a.id) - recentIds.indexOf(b.id));
    else visible = visible.slice().sort((a, b) => posProductName(a).localeCompare(posProductName(b), state.lang === 'ar' ? 'ar' : 'en'));
  }

  const countIn = (list) => activeProducts.filter((p) => list.includes(p.id)).length;
  const modeChip = (m, label, count, title = '') =>
    `<button type="button" class="pos-cat-chip" data-pos-mode="${m}" aria-current="${mode === m}"${title ? ` title="${esc(title)}"` : ''}>${esc(label)} <i>${count}</i></button>`;
  const currentRoot = mode === 'category' ? posCatParts(state.category).root : '';
  const chips = [
    modeChip('all', t('all'), activeProducts.length),
    modeChip('frequent', t('pos_frequent'), countIn(frequentIds)),
    modeChip('favorites', t('pos_favorites'), countIn(favs)),
    modeChip('recent', t('pos_recent'), countIn(recentIds)),
    ...rootNames.map((root) => `<button type="button" class="pos-cat-chip" data-cat="${esc(root)}" aria-current="${mode === 'category' && currentRoot === root}">${esc(root)} <i>${roots.get(root).count}</i></button>`),
  ].join('');
  let subcats = '';
  if (mode === 'category') {
    const info = roots.get(currentRoot);
    if (info && info.children.size) {
      subcats = `<div class="pos-subcats">
        <button type="button" data-subcat="${esc(currentRoot)}" aria-current="${state.category === currentRoot}">${t('all')}</button>
        ${[...info.children.entries()].sort((a, b) => a[0].localeCompare(b[0], state.lang === 'ar' ? 'ar' : 'en'))
          .map(([full, count]) => `<button type="button" data-subcat="${esc(full)}" aria-current="${state.category === full}">${esc(posCatParts(full).child)} <i>${count}</i></button>`).join('')}
      </div>`;
    }
  }

  const card = (p) => {
    const out = p.stock <= 0;
    const low = !out && p.stock <= p.low_stock;
    const noPrice = !p.price;
    const stopped = !!p.stop_sale;
    const off = out || noPrice || stopped;
    const inCart = state.cart.find((l) => l.id === p.id);
    const fav = favs.includes(p.id);
    const name = posProductName(p);
    const unit = String(p.unit || '').trim();
    const code = p.barcode || p.sku || '';
    const tags = [
      Number(p.discount) > 0 ? `<span class="pc-tag disc">-${Number(p.discount)}%</span>` : '',
      vatOn && Number(p.tax ?? 15) === 0 ? `<span class="pc-tag">${t('pos_no_vat')}</span>` : '',
    ].join('');
    const stockText = inCart ? tN('pos_in_cart', fmtQty(inCart.qty))
      : stopped ? t('stop_sale_on') : out ? t('pos_out_stock')
        : low ? tN('pos_stock_low_n', fmtQty(p.stock)) : tN('pos_stock_n', fmtQty(p.stock));
    const stockCls = inCart ? ' in' : (stopped || out) ? ' out' : low ? ' low' : '';
    return `<div class="pcard${off ? ' is-out' : ''}${inCart ? ' in-cart' : ''}${state.posView === 'list' ? ' is-list' : ''}">
      <button type="button" class="pcard-main" data-add="${p.id}" ${off ? 'disabled' : ''} title="${esc(name)}">
        <span class="pc-name">${esc(name)}</span>
        <span class="pc-price">${noPrice ? t('set_price') : money(p.price)}${unit ? `<small class="pc-unit">/ ${esc(unit)}</small>` : ''}${tags}</span>
        <span class="pc-meta"><span class="pc-stock${stockCls}">${esc(stockText)}</span><span class="pc-code">${esc(code)}</span></span>
      </button>
      <button type="button" class="pcard-fav${fav ? ' is-on' : ''}" data-fav="${p.id}" aria-pressed="${fav}" title="${t('pos_favorite')}" aria-label="${t('pos_favorite')}">★</button>
    </div>`;
  };
  const limit = Math.max(80, Number(state.posLimit) || 80);
  const shown = visible.slice(0, limit);
  const more = visible.length > shown.length
    ? `<div class="pos-load-more"><span>${t('pos_showing')} ${shown.length} / ${visible.length}</span><button type="button" class="btn line sm" id="pos-load-more">${t('pos_load_more')}</button></div>` : '';
  let emptyBlock = '';
  if (!activeProducts.length) {
    emptyBlock = `<div class="pos-empty-grid"><b>${t('pos_no_products')}</b><span class="muted">${t('pos_no_products_hint')}</span></div>`;
  } else if (!visible.length) {
    const msg = mode === 'favorites' ? t('pos_no_favorites')
      : mode === 'frequent' ? t('pos_no_frequent')
        : mode === 'recent' ? t('pos_no_recent')
          : (mode === 'category' && !query ? t('pos_empty_cat') : t('no_results'));
    emptyBlock = `<div class="pos-empty-grid"><b>${msg}</b><span class="muted">${t('pos_empty_filter_hint')}</span><button type="button" class="btn line sm" id="pos-empty-clear">${t('clear_filters')}</button></div>`;
  }
  const grid = visible.length
    ? `<div class="pcard-grid${state.posView === 'list' ? ' is-list' : ''}">${shown.map(card).join('')}</div>${more}`
    : emptyBlock;

  const summary = cartSummary(state.cart, state.cartDiscount || 0, vatOn);
  const rawGross = state.cart.reduce((sum, l) => sum + Math.round((Number(l.price) || 0) * (Number(l.qty) || 0)), 0);
  const itemDiscounts = Math.max(0, rawGross - summary.gross);
  const payment = state.cartPayment || 'cash';
  const tendered = toHalalas(state.cartPaid || '');
  const remaining = payment === 'cash' && tendered > 0 && tendered < summary.total ? summary.total - tendered : 0;
  const change = payment === 'cash' && tendered > summary.total ? tendered - summary.total : 0;
  const itemCount = state.cart.reduce((sum, l) => sum + (Number(l.qty) || 0), 0);
  const productFor = (l) => state.products.find((p) => p.id === l.id) || {};
  const allSelected = state.cart.length > 0 && state.cart.every((l) => state.posSel.includes(l.id));
  const canDiscount = can('sales.discount');
  const canPrice = can('sales.discount');

  const line = (l, i) => {
    const p = productFor(l);
    const net = cartLineNet(l);
    const unit = l.unit || p.unit || '';
    const decimal = isWeightUnit(unit);
    const name = state.lang === 'ar' ? l.name_ar : l.name_en || l.name_ar;
    const barcode = l.barcode || p.barcode || '';
    const selected = state.posSel.includes(l.id);
    const activeRow = state.posActive === i;
    const open = activeRow || selected;
    return `<div class="oi${selected ? ' is-selected' : ''}${activeRow ? ' is-active' : ''}${open ? ' is-open' : ''}" id="oi-row-${i}" data-row="${i}" tabindex="0">
      <input type="checkbox" class="oi-check" data-sel="${l.id}" ${selected ? 'checked' : ''} aria-label="${esc(name)}">
      <div class="oi-title">
        <b class="oi-name" title="${esc(name)}">${esc(name)}</b>
        <span class="oi-meta">${barcode ? `<small dir="ltr">${esc(barcode)}</small>` : ''}${unit ? `<span>${esc(unit)}</span>` : ''}<span class="oi-unit-mini">${money(l.price)}</span>${Number(l.discount) > 0 ? `<span class="oi-tag disc">-${Number(l.discount)}%</span>` : ''}${l.priceCustom ? `<span class="oi-tag">${t('pos_price_override')}</span>` : ''}</span>
      </div>
      <span class="oi-unit-price">${money(l.price)}${Number(l.discount) > 0 ? `<i>-${Number(l.discount)}%</i>` : ''}</span>
      <div class="qty-edit">
        <button type="button" data-dec="${i}" aria-label="${t('minus')}">−</button>
        <input data-qty="${i}" type="number" inputmode="${decimal ? 'decimal' : 'numeric'}" min="${decimal ? '0.001' : '1'}" max="999" step="${decimal ? '0.001' : '1'}" value="${fmtQty(l.qty)}" aria-label="${t('qty')}">
        <button type="button" data-inc="${i}" aria-label="${t('add')}">+</button>
      </div>
      <b class="oi-total">${money(net)}</b>
      <button type="button" class="row-remove oi-remove" data-rm="${i}" aria-label="${t('remove')}">×</button>
      ${open ? `<div class="oi-edit">
        <label class="oi-mini"><span>${t('price')}</span><input class="inv-input inv-price" data-price="${i}" aria-label="${t('price')}" placeholder="0.00" type="number" min="0" step="0.01" inputmode="decimal" value="${money(l.price)}" ${canPrice ? '' : 'readonly title="' + esc(t('pos_permission_price')) + '"'}></label>
        <label class="oi-mini"><span>${t('pos_col_disc')} %</span><input class="inv-input inv-disc" data-disc="${i}" aria-label="${t('pos_col_disc')}" placeholder="0" type="number" min="0" max="100" step="1" inputmode="numeric" value="${Number(l.discount) || ''}" ${canDiscount ? '' : 'readonly title="' + esc(t('pos_permission_discount')) + '"'}></label>
        <button type="button" class="oi-note inv-note ${l.note ? 'has-note' : ''}" data-note="${i}" title="${esc(l.note || t('pos_add_note'))}">${l.note ? esc(l.note) : '+ ' + t('pos_note')}</button>
      </div>` : ''}
    </div>`;
  };
  const lines = state.cart.map(line).join('');

  const customerOpts = [`<option value="">${t('walkin')}</option>`]
    .concat((state.customers || []).map((c) => `<option value="${c.id}"${Number(state.cartCustomer) === c.id ? ' selected' : ''}>${esc(c.name)}</option>`)).join('');
  const customerName = (state.customers || []).find((c) => c.id === Number(state.cartCustomer))?.name || t('walkin');
  const quickProducts = shown.slice(0, 80).map((p) => `<option value="${p.id}">${esc(posProductName(p))} · ${money(p.price)}</option>`).join('');
  const reg = state.cash?.session;
  const today = todayStr().split('-').reverse().join('/');
  const filterCount = [adv.code, adv.supplier, adv.unit].filter(Boolean).length
    + (state.posStock && state.posStock !== 'all' ? 1 : 0)
    + (mode === 'category' ? 1 : 0);
  const categoryOptions = [`<option value="">${t('all')}</option>`]
    .concat(rootNames.map((r) => `<option value="${esc(r)}"${mode === 'category' && state.category === r ? ' selected' : ''}>${esc(r)}</option>`))
    .concat([...new Set(activeProducts.map((p) => String(p.category || '').trim()).filter((c) => c && posCatParts(c).child))].sort()
      .map((c) => `<option value="${esc(c)}"${mode === 'category' && state.category === c ? ' selected' : ''}>${esc(c)}</option>`))
    .join('');
  const supplierOptions = [`<option value="">${t('all')}</option>`]
    .concat(supplierIds.map((id) => `<option value="${id}"${String(adv.supplier || '') === String(id) ? ' selected' : ''}>${esc(supplierNames.get(id) || `#${id}`)}</option>`)).join('');
  const unitOptions = [`<option value="">${t('all')}</option>`]
    .concat(units.map((u) => `<option value="${esc(u)}"${adv.unit === u ? ' selected' : ''}>${esc(u)}</option>`)).join('');

  return `
  <div class="pos-screen${state.posSheet ? ' pos-sheet-open' : ''}">
    <header class="pos-bar">
      <div class="pos-bar-id">
        <button type="button" class="pos-menu-btn" id="pos-side-toggle" aria-pressed="${state.sidebarHidden ? 'true' : 'false'}" title="${t(state.sidebarHidden ? 'pos_show_menu' : 'pos_hide_menu')} (Ctrl+B)" aria-label="${t(state.sidebarHidden ? 'pos_show_menu' : 'pos_hide_menu')}">☰</button>
        <div class="pos-bar-title"><b>${t('pos')}</b><span>${t('pos_simplified_invoice')}</span></div>
        <div class="pos-bar-meta">
          <span class="pos-meta-chip"><i>${t('number')}</i><b>${t('pos_auto_number')}</b></span>
          <span class="pos-meta-chip"><i>${t('date')}</i><b dir="ltr">${today}</b></span>
          <button type="button" class="reg-chip ${reg ? 'is-open' : 'is-closed'}" id="pos-register" title="${t('pos_cash_fund')}">${reg ? t('pos_register_open') : t('pos_register_closed')}</button>
          <span class="pos-meta-chip pos-cashier-chip"><i>${t('cashier')}</i><b>${esc(state.user?.name || '')}</b></span>
          <span class="pos-avatar" title="${esc(t('cashier') + ': ' + (state.user?.name || ''))}" aria-hidden="true">${esc(((state.user?.name || state.settings?.seller?.name || 'SnS').trim().charAt(0) || 'S').toUpperCase())}</span>
        </div>
      </div>
      <div class="pos-entry">
        <label class="pos-scan-box" for="scan-input"><i class="pos-scan-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></i><span>${t('barcode')}</span><input id="scan-input" class="pos-scan" value="${posPhone() ? esc(state.query) : ''}" placeholder="${t('pos_scan_search')}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" dir="ltr" aria-label="${t('barcode')}"></label>
        <label class="pos-search-box" for="pos-search"><span>${t('search_short')}</span><input id="pos-search" placeholder="${t('pos_product_search')}" value="${esc(state.query)}" autocomplete="off"><kbd>F8</kbd></label>
      </div>
      <div class="pos-bar-actions">
        <button type="button" class="pos-cust-btn" id="pos-customer-top" title="${t('customer')} (F6)">${t('customer')}: <b>${esc(customerName)}</b></button>
      </div>
    </header>

    <div class="pos-workspace">
      <section class="pos-catalog-panel" aria-label="${t('pos_catalog')}">
        <div class="pos-cat-row" role="tablist" aria-label="${t('category')}">${chips}</div>
        ${subcats}
        <div class="pos-catalog-tools">
          <span class="pos-count-text">${visible.length} ${t('pos_products')}</span>
          <div class="pos-view-seg" role="group" aria-label="${t('pos_grid')} / ${t('pos_list')}">
            <button type="button" class="seg-btn" data-pos-view="grid" aria-current="${state.posView !== 'list'}">${t('pos_grid')}</button>
            <button type="button" class="seg-btn" data-pos-view="list" aria-current="${state.posView === 'list'}">${t('pos_list')}</button>
          </div>
          <button type="button" class="btn line sm pos-filter-btn" id="pos-filter-btn" aria-expanded="${state.posFiltersOpen ? 'true' : 'false'}">${t('pos_filters')}${filterCount ? ` <span class="pos-filter-count">${filterCount}</span>` : ''}</button>
          <label class="pos-quick-box"><span>${t('pos_quick_add')}</span><select id="pos-quickpick"><option value="">${t('select_product')}</option>${quickProducts}</select></label>
        </div>
        ${state.posFiltersOpen ? `<div class="pos-filters" id="pos-adv">
          <label class="field"><span>${t('pos_code')}</span><input id="pos-code" value="${esc(adv.code || '')}" placeholder="SKU / PLU / #" autocomplete="off" dir="ltr"></label>
          <label class="field"><span>${t('category')}</span><select id="pos-cat-filter">${categoryOptions}</select></label>
          <label class="field"><span>${t('supplier')}</span><select id="pos-supplier">${supplierOptions}</select></label>
          <label class="field"><span>${t('pos_col_unit')}</span><select id="pos-unit">${unitOptions}</select></label>
          <label class="field"><span>${t('pos_stock_filter')}</span><select id="pos-stock">
            <option value="all"${!state.posStock || state.posStock === 'all' ? ' selected' : ''}>${t('pos_all_stock')}</option>
            <option value="in"${state.posStock === 'in' ? ' selected' : ''}>${t('pos_in_stock')}</option>
            <option value="low"${state.posStock === 'low' ? ' selected' : ''}>${t('pos_low_stock')}</option>
            <option value="out"${state.posStock === 'out' ? ' selected' : ''}>${t('pos_out_stock')}</option>
          </select></label>
          <label class="field"><span>${t('pos_sort_by')}</span><select id="pos-sort">
            <option value="name"${!state.posSort || state.posSort === 'name' ? ' selected' : ''}>${t('pos_sort_name')}</option>
            <option value="price"${state.posSort === 'price' ? ' selected' : ''}>${t('pos_sort_price')}</option>
            <option value="stock"${state.posSort === 'stock' ? ' selected' : ''}>${t('pos_sort_stock')}</option>
          </select></label>
          <button type="button" class="btn line sm" id="pos-filter-reset">${t('clear_filters')}</button>
        </div>` : ''}
        <div class="pos-catalog-scroll" data-keep-scroll="catalog">${grid}</div>
      </section>

      <aside class="pos-invoice-panel" aria-label="${t('cart')}">
        <div class="ord-head">
          <div class="ord-title-row">
            <button type="button" class="pos-sheet-back" id="pos-sheet-back" aria-label="${t('back')}" title="${t('back')}"><span aria-hidden="true">‹</span></button>
            <h2>${t('cart')}</h2>
            <span class="ord-count">${fmtQty(itemCount)} ${t('pos_items')}</span>
            <button type="button" class="ord-clear" id="clear-cart" ${state.cart.length ? '' : 'disabled'} title="${t('pos_clear_confirm')}">${t('clear')}</button>
            <button type="button" class="pos-sheet-more" id="pos-sheet-more" aria-label="${t('pos_more_options')}" title="${t('pos_more_options')}"><span aria-hidden="true">⋯</span></button>
          </div>
          <div class="ord-controls">
            <div class="ord-field ord-customer"><span>${t('customer')}</span>
              <div class="ord-inline"><select id="cart-customer" aria-label="${t('customer')}">${customerOpts}</select>
                <button type="button" class="ord-icon-btn" id="pos-customer-pick" title="${t('customer')} (F6)" aria-label="${t('customer')}">⌄</button>
                <button type="button" class="ord-icon-btn" id="cust-quick" title="${t('add_customer')}" aria-label="${t('add_customer')}">+</button></div>
            </div>
            <label class="ord-field ord-payment"><span>${t('payment')}</span>
              <select id="cart-payment" aria-label="${t('payment')}">${['cash', 'card', 'mada', 'transfer', 'credit', 'split'].map((p) => `<option value="${p}"${payment === p ? ' selected' : ''}>${payName(p)}</option>`).join('')}</select>
            </label>
          </div>
          ${!reg ? `<div class="ord-notice"><span>${t('pos_register_closed_hint')}</span><button type="button" id="ord-open-reg">${t('pos_open_register')}</button></div>` : ''}
        </div>

        ${state.posSel.length ? `<div class="pos-selbar"><span><b>${state.posSel.length}</b> ${t('pos_selected')}</span>
          <button type="button" class="btn line sm" id="pos-multi">${t('pos_multi_edit')}</button>
          <button type="button" class="btn line sm danger-text" id="pos-remove-sel">${t('pos_remove_selected')}</button></div>` : ''}

        ${state.cart.length
          ? `<div class="ord-items" data-keep-scroll="invoice">${lines}</div>`
          : `<div class="ord-empty"><b>${t('pos_empty_title')}</b><span>${t('pos_empty')}</span><small>${t('pos_empty_hint')}</small></div>`}

        <details class="pos-details" id="pos-details" ${state.posDetailsOpen ? 'open' : ''}>
          <summary>${t('pos_more')}</summary>
          <div class="pos-detail-grid">
            <label class="field"><span>${t('cashier')}</span><input id="cart-cashier" value="${esc(state.user?.name || '')}" readonly title="${t('cashier')}"></label>
            <label class="field pos-note-field"><span>${t('pos_invoice_note')}</span><input id="cart-note" value="${esc(state.cartNote || '')}" placeholder="${t('pos_note')}"></label>
          </div>
        </details>

        <div class="pos-summary">
          <div class="ord-sum-lines">
            <div><span>${t('subtotal')}</span><b>${money(rawGross)}</b></div>
            ${itemDiscounts ? `<div><span>${t('pos_item_discounts')}</span><b class="neg">-${money(itemDiscounts)}</b></div>` : ''}
            ${summary.discount ? `<div><span>${t('pos_invoice_discount')}</span><b class="neg">-${money(summary.discount)}</b></div>` : ''}
            <div><span>${t('vat')}</span><b>${money(summary.vat)}</b></div>
          </div>
          <div class="ord-total-row">
            <span class="ord-total-label">${t('total')}</span>
            <b class="ord-total-val">${sar(summary.total)}</b>
          </div>
          ${payment === 'split' ? splitBlock(summary.total) : ''}
          ${payment === 'cash' ? `<div class="ord-cash">
            <label class="ord-paid-field"><span>${t('paid')}</span><input type="number" min="0" step="0.5" inputmode="decimal" id="cart-paid" value="${esc(state.cartPaid || '')}" placeholder="${money(summary.total)}"></label>
            <div class="ord-cash-stat"><span>${t('pos_remaining')}</span><b id="cart-remaining" class="${remaining ? 'due' : ''}">${money(remaining)}</b></div>
            <div class="ord-cash-stat"><span>${t('change')}</span><b id="cart-change" class="ok">${money(change)}</b></div>
          </div>` : ''}
        </div>

        <div class="ord-charge">
          <button type="button" class="btn pos-checkout" id="checkout" ${state.cart.length && !state.checkoutBusy ? '' : 'disabled'}>
            <span class="pos-checkout-label">${state.checkoutBusy ? t('pos_processing') : t('checkout')}</span>
            <span class="pos-checkout-sum">${sar(summary.total)}</span>
            <span class="pos-checkout-kbds"><kbd>F9</kbd><kbd>Ctrl+Enter</kbd></span>
          </button>
          <div class="pos-sheet-quick">
            <button type="button" class="sq-btn" id="sheet-hold" ${state.cart.length ? '' : 'disabled'}>${t('hold')}</button>
            <button type="button" class="sq-btn" id="sheet-discount" ${state.cart.length ? '' : 'disabled'}>${t('discount_l')}</button>
            <button type="button" class="sq-btn" id="sheet-pending">${t('pos_pending_short')}</button>
            <button type="button" class="sq-btn" id="sheet-print" ${state.lastSale?.sale ? '' : 'disabled'}>${t('print')}</button>
          </div>
        </div>
      </aside>
    </div>

    <footer class="pos-actions" role="toolbar" aria-label="${t('quick_actions')}">
      <button type="button" class="pa-btn" id="pos-new"><span>${t('pos_new_invoice')}</span><kbd>F1</kbd></button>
      <button type="button" class="pa-btn" id="pos-hold" ${state.cart.length ? '' : 'disabled'}><span>${t('hold')}</span><kbd>F2</kbd></button>
      <button type="button" class="pa-btn" id="pos-discount-btn" ${state.cart.length ? '' : 'disabled'}><span>${t('pos_apply_discount')}</span><kbd>F3</kbd></button>
      <button type="button" class="pa-btn" id="pos-pending-btn"><span>${t('pos_pending')}</span><kbd>F4</kbd></button>
      <button type="button" class="pa-btn" id="pos-print" ${state.cart.length || state.lastSale ? '' : 'disabled'}><span>${state.cart.length ? t('pos_charge_print') : t('pos_print_order')}</span><kbd>F5</kbd></button>
      <button type="button" class="pa-btn" id="pos-reprint" ${state.lastSale?.sale ? '' : 'disabled'}><span>${t('pos_reprint_last')}</span></button>
      <button type="button" class="pa-btn" id="pos-cash"><span>${t('pos_drawer')}</span></button>
      <details class="pos-more-menu" id="pos-more-menu">
        <summary class="pa-btn"><span>${t('pos_more_options')}</span><kbd>⌃</kbd></summary>
        <div class="pos-more-pop">
          <button type="button" id="pos-handover">${state.lang === 'ar' ? 'تسليم الصندوق' : 'Handover'}</button>
          <button type="button" id="pos-eod">${state.lang === 'ar' ? 'إغلاق اليوم' : 'End of day'}</button>
          <button type="button" id="pos-prev">${t('pos_prev_invoices')}</button>
          <button type="button" id="pos-help">${t('pos_shortcuts')} <kbd>?</kbd></button>
          <button type="button" id="pos-close">${t('pos_close_screen')}</button>
        </div>
      </details>
    </footer>

    <div class="pos-mobile-bar">
      <button type="button" class="pmb-total" id="pmb-total" aria-label="${t('cart')}">
        <span>${fmtQty(itemCount)} ${t('pos_items')} · ${t('pos_tap_review')}</span>
        <b>${sar(summary.total)}</b>
      </button>
      <span class="pmb-chev" aria-hidden="true">›</span>
      <button type="button" class="btn pmb-checkout" id="pmb-checkout" ${state.cart.length && !state.checkoutBusy ? '' : 'disabled'}>${t('checkout')}</button>
    </div>
  </div>`;
}

function setNavCollapsed(collapsed) {
  state.sidebarHidden = !!collapsed;
  try { localStorage.setItem('pos_sidebar_hidden', state.sidebarHidden ? '1' : '0'); } catch { /* storage can be blocked */ }
  let narrow = false;
  try { narrow = window.matchMedia('(max-width: 900px)').matches; } catch { narrow = window.innerWidth <= 900; }
  if (!narrow) document.querySelector('.app-shell')?.classList.toggle('side-collapsed', state.sidebarHidden && state.view === 'pos');
  const btn = document.getElementById('pos-side-toggle');
  if (btn) {
    const label = t(state.sidebarHidden ? 'pos_show_menu' : 'pos_hide_menu');
    btn.setAttribute('aria-pressed', String(state.sidebarHidden));
    btn.title = `${label} (Ctrl+B)`;
    btn.setAttribute('aria-label', label);
  }
}

async function loadPosStats() {
  try {
    const q = state.branchId ? `?branch=${state.branchId}` : '';
    const res = await api('GET', `/api/pos/stats${q}`);
    state.posStats = { frequent: res.frequent || [], recent: res.recent || [] };
  } catch { state.posStats = state.posStats || { frequent: [], recent: [] }; }
}

function newInvoice(confirmFirst = true) {
  if (state.cart.length && confirmFirst && !confirm(t('pos_clear_confirm'))) return false;
  state.cart = []; state.cartDiscount = 0; state.cartCustomer = null; state.cartPaid = ''; state.cartSplit = {};
  state.cartNote = ''; state.cartPayment = 'cash'; state.posSel = []; state.posActive = -1;
  state.posSheet = false;
  state.focusScan = true; refreshPos();
  return true;
}

function discountModal() {
  if (!can('sales.discount')) { toast(t('pos_permission_discount'), true); return; }
  if (!state.cart.length) { toast(t('pos_empty'), true); return; }
  const vatOn = state.settings.store?.vat_enabled !== false;
  const gross = cartSummary(state.cart, 0, vatOn).gross;
  openModal(`<h2>${t('pos_apply_discount')}</h2>
    <p class="muted">${t('pos_discount_base')}: ${money(gross)}</p>
    <label class="field"><span>${t('pos_discount_amount')}</span><input id="dm-amount" type="number" min="0" max="${money(gross)}" step="0.5" inputmode="decimal" value="${state.cartDiscount ? money(state.cartDiscount) : ''}" placeholder="0.00"></label>
    <div class="quick-discounts"><span>${t('quick_discount')}</span>
      ${[5, 10, 15, 20].map((pct) => `<button type="button" class="btn line sm" data-dm-pct="${pct}">${pct}%</button>`).join('')}
      <button type="button" class="btn line sm" data-dm-pct="0">${t('clear')}</button></div>
    <div class="row" style="margin-top:14px"><button type="button" class="btn grow" id="dm-apply">${t('pos_apply')}</button><button type="button" class="btn line" id="dm-cancel">${t('cancel')}</button></div>`);
  const input = document.getElementById('dm-amount');
  document.getElementById('dm-cancel').addEventListener('click', closeModal);
  document.getElementById('dm-apply').addEventListener('click', () => {
    const amount = Math.max(0, Math.min(gross, toHalalas(input.value)));
    state.cartDiscount = amount > 0 && amount < gross ? amount : amount >= gross ? Math.max(0, gross - 1) : 0;
    closeModal(); state.focusScan = true; refreshPos();
  });
  document.querySelectorAll('[data-dm-pct]').forEach((b) => b.addEventListener('click', () => {
    const pct = Number(b.dataset.dmPct) || 0;
    input.value = pct ? ((Math.round((gross * pct) / 100)) / 100).toFixed(2) : '';
  }));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); document.getElementById('dm-apply').click(); } });
  setTimeout(() => { input.focus(); input.select(); }, 30);
}

function focusProductSearch() {
  const el = document.getElementById(posPhone() ? 'scan-input' : 'pos-search');
  if (!el) return;
  el.focus();
  el.select();
}

function focusPaymentMethod() {
  const el = document.getElementById('cart-payment');
  if (!el) return;
  el.focus();
  try { el.showPicker?.(); } catch { /* picker needs a direct gesture in some browsers */ }
}

function wirePos() {
  if (!state.loaded.posStats) {
    state.loaded.posStats = true;
    loadPosStats().then(() => { if (state.view === 'pos') refreshPos(); });
  }
  if (!state.loaded.posCash && can('reports.view')) {
    state.loaded.posCash = true;
    loadCash().then(() => refreshPos()).catch(() => {});
  }
  const addToCart = (p, focusScan = false) => {
    if (!p) return;
    const line = state.cart.find((l) => l.id === p.id);
    if (line) line.qty = Math.min(999, roundQty((Number(line.qty) || 0) + 1));
    else state.cart.push({
      id: p.id, name_ar: p.name_ar, name_en: p.name_en, price: p.price, qty: 1,
      discount: Number(p.discount) || 0, tax: Number(p.tax ?? 15), barcode: p.barcode || '',
      sku: p.sku || '', unit: p.unit || '', image: p.image || '', note: '', priceCustom: false,
    });
    if (focusScan) state.focusScan = true;
  };
  const playBeep = (ok = true) => {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      state.audioCtx = state.audioCtx || new Ctx();
      const ctx = state.audioCtx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.value = ok ? 1180 : 260;
      gain.gain.value = 0.05;
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + (ok ? 0.07 : 0.2));
    } catch { /* audio is optional */ }
  };
  const findScanProduct = (raw) => {
    const code = String(raw || '').trim().toLowerCase();
    if (!code) return null;
    const match = state.products.find((x) => x.active && !x.stop_sale
      && ((x.barcode && String(x.barcode).toLowerCase() === code) || (x.sku && String(x.sku).toLowerCase() === code)));
    if (match) return match;
    const idMatch = /^#(\d+)$/.exec(code);
    if (idMatch) return state.products.find((x) => x.active && !x.stop_sale && String(x.id) === idMatch[1]) || null;
    return null;
  };
  const scanInput = document.getElementById('scan-input');
  if (scanInput) {
    // On phones the scan box is also the product search: focusing it on every
    // refresh would pop the keyboard, so only the desktop sell screen keeps it ready.
    if (state.focusScan) { state.focusScan = false; if (!compactPos()) scanInput.focus(); }
    const scanProduct = (raw, quiet = false) => {
      const el = document.getElementById('scan-input') || scanInput;
      const code = String(raw || '').trim().toLowerCase();
      if (!code) return false;
      const product = findScanProduct(raw);
      if (!product) {
        if (!quiet) { playBeep(false); toast(t('barcode_not_found'), true); el.focus(); el.select?.(); }
        return false;
      }
      el.value = '';
      clearTimeout(state.scanTimer);
      clearTimeout(state.filterTimer);
      addToCart(product, true);
      playBeep(true);
      if (posPhone()) { state.query = ''; state.posLimit = 80; }
      refreshPos();
      return true;
    };
    const stopScanTimer = () => { clearTimeout(state.scanTimer); clearTimeout(state.filterTimer); };
    // A USB or built-in barcode scanner sends the whole code in a fast burst.
    // Once the input settles, add the matched product without waiting for Enter
    // or a click. On phones the same box is the product search: manual typing
    // filters the catalogue after a short pause, so a scan burst never redraws
    // the grid between key presses.
    scanInput.addEventListener('input', () => {
      stopScanTimer();
      const rawValue = scanInput.value;
      if (posPhone()) {
        if (state.query !== rawValue) {
          state.focusScan = false;
          const value = rawValue.trim();
          if (value.length >= 2) {
            state.scanTimer = setTimeout(() => {
              const el = document.getElementById('scan-input');
              scanProduct((el ? el.value : rawValue).trim(), true);
            }, 120);
          }
          state.filterTimer = setTimeout(() => {
            const el = document.getElementById('scan-input');
            const current = el ? el.value : rawValue;
            if (current === state.query) return;
            state.query = current;
            state.posLimit = 80;
            refreshPos();
          }, 90);
          return;
        }
      }
      const value = rawValue.trim();
      if (value.length < 2) return;
      state.scanTimer = setTimeout(() => scanProduct(value, true), 80);
    });
    scanInput.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        const first = document.querySelector('[data-add]:not(:disabled)');
        if (first) { event.preventDefault(); first.focus(); }
        return;
      }
      if (event.key === 'Escape') {
        if (posPhone() && scanInput.value) {
          event.preventDefault();
          state.query = ''; state.posLimit = 80;
          state.focusScan = false;
          stopScanTimer();
          refreshPos();
        }
        return;
      }
      if (event.key !== 'Enter') return;
      event.preventDefault();
      stopScanTimer();
      const raw = scanInput.value.trim();
      if (!raw) return;
      if (posPhone()) {
        if (findScanProduct(raw)) { scanProduct(raw); return; }
        const cards = [...document.querySelectorAll('[data-add]:not(:disabled)')];
        const single = cards.length === 1 ? state.products.find((x) => String(x.id) === cards[0].dataset.add) : null;
        if (single) {
          addToCart(single, true);
          state.query = ''; state.posLimit = 80;
          state.focusScan = false;
          scanInput.blur();
          refreshPos();
          return;
        }
        if (cards.length > 1) { cards[0].focus(); return; }
        playBeep(false); toast(t('no_results'), true);
        return;
      }
      scanProduct(raw);
    });
  }
  const search = document.getElementById('pos-search');
  if (search) {
    search.addEventListener('input', () => { state.query = search.value; state.posLimit = 80; refreshPos(); });
    search.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        const first = document.querySelector('[data-add]:not(:disabled)');
        if (first) { event.preventDefault(); first.focus(); }
        return;
      }
      if (event.key === 'Enter') {
        const code = search.value.trim().toLowerCase();
        if (!code) return;
        const exact = findScanProduct(code);
        const cards = [...document.querySelectorAll('[data-add]:not(:disabled)')];
        const p = exact || (cards.length === 1 ? state.products.find((x) => String(x.id) === cards[0].dataset.add) : null);
        if (!p) return;
        event.preventDefault();
        addToCart(p, true);
        state.query = '';
        state.posLimit = 80;
        search.blur();
        refreshPos();
      }
    });
    search.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (search.value) { event.preventDefault(); state.query = ''; search.value = ''; state.posLimit = 80; refreshPos(); }
    });
  }
  document.getElementById('pos-quickpick')?.addEventListener('change', (event) => {
    const p = state.products.find((x) => x.id === Number(event.target.value));
    if (p) { addToCart(p, true); event.target.value = ''; refreshPos(); }
  });
  document.querySelectorAll('[data-pos-view]').forEach((b) => b.addEventListener('click', () => {
    state.posView = b.dataset.posView;
    localStorage.setItem('pos_catalog_view', state.posView);
    refreshPos();
  }));
  document.getElementById('pos-filter-btn')?.addEventListener('click', () => {
    state.posFiltersOpen = !state.posFiltersOpen; refreshPos();
  });
  document.getElementById('pos-side-toggle')?.addEventListener('click', togglePosSidebar);
  document.querySelectorAll('[data-pos-mode]').forEach((b) => b.addEventListener('click', () => {
    state.posMode = b.dataset.posMode;
    state.category = '';
    state.posLimit = 80;
    state.focusScan = true;
    refreshPos();
  }));
  $app.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => {
    state.posMode = 'category';
    state.category = b.dataset.cat;
    state.posLimit = 80;
    state.focusScan = true;
    refreshPos();
  }));
  $app.querySelectorAll('[data-subcat]').forEach((b) => b.addEventListener('click', () => {
    state.category = b.dataset.subcat;
    state.posLimit = 80;
    state.focusScan = true;
    refreshPos();
  }));
  document.getElementById('pos-code')?.addEventListener('input', (e) => {
    state.posAdv = { ...(state.posAdv || {}), code: e.target.value };
    state.posLimit = 80;
    refreshPos();
  });
  document.getElementById('pos-cat-filter')?.addEventListener('change', (e) => {
    const v = e.target.value;
    if (v) { state.posMode = 'category'; state.category = v; } else { state.posMode = 'all'; state.category = ''; }
    state.posLimit = 80; refreshPos();
  });
  document.getElementById('pos-supplier')?.addEventListener('change', (e) => {
    state.posAdv = { ...(state.posAdv || {}), supplier: e.target.value };
    state.posLimit = 80; refreshPos();
  });
  document.getElementById('pos-unit')?.addEventListener('change', (e) => {
    state.posAdv = { ...(state.posAdv || {}), unit: e.target.value };
    state.posLimit = 80; refreshPos();
  });
  document.getElementById('pos-stock')?.addEventListener('change', (e) => { state.posStock = e.target.value; state.posLimit = 80; refreshPos(); });
  document.getElementById('pos-sort')?.addEventListener('change', (e) => { state.posSort = e.target.value; state.posLimit = 80; refreshPos(); });
  const resetFilters = () => {
    state.posStock = 'all'; state.posSort = 'name'; state.category = ''; state.posMode = 'all'; state.query = '';
    state.posAdv = { code: '', supplier: '', unit: '' }; state.posLimit = 80; state.focusScan = true; refreshPos();
  };
  document.getElementById('pos-filter-reset')?.addEventListener('click', resetFilters);
  document.getElementById('pos-empty-clear')?.addEventListener('click', resetFilters);
  document.getElementById('pos-load-more')?.addEventListener('click', () => {
    state.posLimit = (Number(state.posLimit) || 80) + 80; refreshPos();
  });
  const toggleFav = (id) => {
    const list = (state.posFavs || []).map(Number);
    state.posFavs = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
    localStorage.setItem('pos_favorites', JSON.stringify(state.posFavs));
    refreshPos();
  };
  $app.querySelectorAll('[data-fav]').forEach((b) => b.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    toggleFav(Number(b.dataset.fav));
  }));
  $app.querySelectorAll('[data-add]').forEach((b) => {
    b.addEventListener('click', () => { addToCart(state.products.find((x) => x.id === Number(b.dataset.add)), true); refreshPos(); });
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const cards = [...document.querySelectorAll('[data-add]:not(:disabled)')];
      const at = cards.indexOf(b);
      const next = e.key === 'ArrowDown' ? cards[at + 1] : cards[at - 1];
      if (next) { e.preventDefault(); next.focus(); }
    });
  });
  document.querySelectorAll('[data-sel]').forEach((box) => box.addEventListener('change', () => {
    const id = Number(box.dataset.sel);
    state.posSel = box.checked ? [...new Set([...state.posSel, id])] : state.posSel.filter((x) => x !== id);
    if (!compactPos()) state.posActive = state.cart.findIndex((l) => l.id === id);
    refreshPos();
  }));
  document.getElementById('pos-sel-all')?.addEventListener('change', (e) => {
    state.posSel = e.target.checked ? state.cart.map((l) => l.id) : [];
    refreshPos();
  });
  document.querySelectorAll('[data-row]').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('input,button,select,textarea,a,label')) return;
      const i = Number(row.dataset.row);
      if (compactPos()) { lineEditForm(i); return; }
      state.posActive = state.posActive === i ? -1 : i;
      refreshPos();
    });
    row.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (e.target.closest('input,select,textarea')) return;
      const rows = [...document.querySelectorAll('[data-row]')];
      const at = rows.indexOf(row);
      const next = e.key === 'ArrowDown' ? rows[at + 1] : rows[at - 1];
      if (next) { e.preventDefault(); state.posActive = Number(next.dataset.row); next.focus(); refreshPos(); }
    });
  });
  document.querySelectorAll('[data-inc]').forEach((b) => b.addEventListener('click', () => {
    const i = Number(b.dataset.inc); const l = state.cart[i]; if (!l) return;
    l.qty = normalizeQty(l, (Number(l.qty) || 0) + qtyStepFor(l));
    state.posActive = i; refreshPos();
  }));
  document.querySelectorAll('[data-dec]').forEach((b) => b.addEventListener('click', () => {
    const i = Number(b.dataset.dec); const l = state.cart[i]; if (!l) return;
    const step = qtyStepFor(l);
    if ((Number(l.qty) || 0) <= step + 1e-9) {
      state.cart.splice(i, 1); state.posSel = state.posSel.filter((id) => id !== l.id);
    } else {
      l.qty = normalizeQty(l, (Number(l.qty) || 0) - step);
    }
    state.posActive = Math.min(i, state.cart.length - 1); refreshPos();
  }));
  document.querySelectorAll('[data-qty]').forEach((input) => input.addEventListener('change', () => {
    const i = Number(input.dataset.qty); const l = state.cart[i]; if (!l) return;
    l.qty = normalizeQty(l, input.value);
    state.posActive = i; refreshPos();
  }));
  document.querySelectorAll('[data-price]').forEach((input) => input.addEventListener('change', () => {
    if (!can('sales.discount')) { toast(t('pos_permission_price'), true); refreshPos(); return; }
    const i = Number(input.dataset.price); const l = state.cart[i]; if (!l) return;
    l.price = toHalalas(input.value); l.priceCustom = true; refreshPos();
  }));
  document.querySelectorAll('[data-disc]').forEach((input) => input.addEventListener('change', () => {
    if (!can('sales.discount')) { toast(t('pos_permission_discount'), true); refreshPos(); return; }
    const i = Number(input.dataset.disc); const l = state.cart[i]; if (!l) return;
    l.discount = Math.max(0, Math.min(100, Number(input.value) || 0)); refreshPos();
  }));
  document.querySelectorAll('[data-note]').forEach((b) => b.addEventListener('click', () => lineNoteForm(Number(b.dataset.note))));
  document.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => {
    const i = Number(b.dataset.rm);
    const removed = state.cart.splice(i, 1)[0];
    if (removed) state.posSel = state.posSel.filter((id) => id !== removed.id);
    state.posActive = -1; state.focusScan = true; refreshPos();
  }));
  const note = document.getElementById('cart-note');
  if (note) note.addEventListener('input', () => { state.cartNote = note.value; });
  const paidBox = document.getElementById('cart-paid');
  if (paidBox) paidBox.addEventListener('input', () => {
    state.cartPaid = paidBox.value;
    const summary = cartSummary(state.cart, state.cartDiscount || 0, state.settings.store?.vat_enabled !== false);
    const tendered = toHalalas(paidBox.value);
    const remaining = tendered > 0 && tendered < summary.total ? summary.total - tendered : 0;
    const change = tendered > summary.total ? tendered - summary.total : 0;
    const remEl = document.getElementById('cart-remaining');
    const chgEl = document.getElementById('cart-change');
    if (remEl) { remEl.textContent = money(remaining); remEl.classList.toggle('due', remaining > 0); }
    if (chgEl) chgEl.textContent = money(change);
  });
  bindSplit();
  const paySelect = document.getElementById('cart-payment');
  if (paySelect) {
    paySelect.addEventListener('change', () => {
      state.cartPayment = paySelect.value;
      if (state.cartPayment !== 'cash') state.cartPaid = '';
      if (state.cartPayment !== 'split') state.cartSplit = {};
      state.focusScan = true;
      refreshPos();
    });
    paySelect.addEventListener('keydown', (e) => {
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && /[A-Za-z0-9]/.test(e.key)) document.getElementById('scan-input')?.focus();
    });
  }
  const custSelect = document.getElementById('cart-customer');
  if (custSelect) {
    custSelect.addEventListener('change', (e) => {
      state.cartCustomer = Number(e.target.value) || null; state.focusScan = true; refreshPos();
    });
    custSelect.addEventListener('keydown', (e) => {
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && /[A-Za-z0-9]/.test(e.key)) document.getElementById('scan-input')?.focus();
    });
  }
  document.getElementById('pos-customer')?.addEventListener('click', customerPicker);
  document.getElementById('pos-customer-top')?.addEventListener('click', customerPicker);
  document.getElementById('pos-customer-pick')?.addEventListener('click', customerPicker);
  document.getElementById('cust-quick')?.addEventListener('click', () => customerForm((created) => {
    state.cartCustomer = created.id; state.focusScan = true; refreshPos();
  }));
  document.getElementById('ord-open-reg')?.addEventListener('click', openCashPanel);
  document.getElementById('pmb-total')?.addEventListener('click', () => setPosSheet(true));
  document.getElementById('pmb-checkout')?.addEventListener('click', () => document.getElementById('checkout')?.click());
  document.getElementById('pos-sheet-back')?.addEventListener('click', () => setPosSheet(false));
  document.getElementById('pos-sheet-more')?.addEventListener('click', posSheetMore);
  document.getElementById('sheet-hold')?.addEventListener('click', () => document.getElementById('pos-hold')?.click());
  document.getElementById('sheet-discount')?.addEventListener('click', () => document.getElementById('pos-discount-btn')?.click());
  document.getElementById('sheet-pending')?.addEventListener('click', () => document.getElementById('pos-pending-btn')?.click());
  document.getElementById('sheet-print')?.addEventListener('click', () => document.getElementById('pos-reprint')?.click());
  document.getElementById('pos-new')?.addEventListener('click', () => newInvoice(true));
  document.getElementById('pos-hold')?.addEventListener('click', holdAndNew);
  document.getElementById('pos-discount-btn')?.addEventListener('click', discountModal);
  document.getElementById('pos-pending-btn')?.addEventListener('click', pendingInvoicesModal);
  document.getElementById('cart-resume')?.addEventListener('click', pendingInvoicesModal);
  document.getElementById('pos-print')?.addEventListener('click', f2Action);
  document.getElementById('pos-reprint')?.addEventListener('click', () => {
    if (state.lastSale?.sale) reprintLastSale();
    else toast(t('no_data'), true);
  });
  document.getElementById('pos-cash')?.addEventListener('click', openCashPanel);
  document.getElementById('pos-register')?.addEventListener('click', openCashPanel);
  document.getElementById('pos-eod')?.addEventListener('click', openCashPanel);
  document.getElementById('pos-handover')?.addEventListener('click', async () => {
    if (!state.cash) { try { await loadCash(); } catch (e) { return toast(e.message, true); } }
    await handoverForm(async () => { state.loaded.cash = false; try { await loadCash(); } catch { /* keep */ } refreshPos(); });
  });
  const moreMenu = document.getElementById('pos-more-menu');
  const closeMenu = () => moreMenu?.removeAttribute('open');
  document.getElementById('pos-prev')?.addEventListener('click', () => { closeMenu(); previousInvoicesModal(); });
  document.getElementById('pos-help')?.addEventListener('click', () => { closeMenu(); shortcutsModal(); });
  document.getElementById('pos-close')?.addEventListener('click', () => { closeMenu(); closePosScreen(); });
  document.getElementById('pos-multi')?.addEventListener('click', multiEditForm);
  document.getElementById('pos-remove-sel')?.addEventListener('click', () => {
    if (!state.posSel.length) return;
    if (!confirm(t('pos_remove_selected') + '؟')) return;
    state.cart = state.cart.filter((l) => !state.posSel.includes(l.id));
    state.posSel = []; state.posActive = -1; state.focusScan = true; refreshPos();
  });
  document.getElementById('clear-cart')?.addEventListener('click', () => newInvoice(true));
  document.getElementById('checkout')?.addEventListener('click', checkout);
  const details = document.getElementById('pos-details');
  if (details) details.addEventListener('toggle', () => { state.posDetailsOpen = details.open; });
  savePosDraft();
}

function refreshPos() {
  if (state.view !== 'pos') { render(); return; }
  const main = document.querySelector('.workspace main');
  if (!main) { render(); return; }
  const active = document.activeElement;
  const focusId = active?.id || '';
  const focusAttr = ['qty', 'price', 'disc'].map((k) => (active?.dataset && active.dataset[k] !== undefined ? `[data-${k}="${active.dataset[k]}"]` : ''))
    .concat(active?.dataset && active.dataset.method !== undefined ? `[data-method="${active.dataset.method}"]` : '')
    .find(Boolean) || '';
  const start = typeof active?.selectionStart === 'number' ? active.selectionStart : null;
  const end = typeof active?.selectionEnd === 'number' ? active.selectionEnd : null;
  const scrolls = [...document.querySelectorAll('[data-keep-scroll]')].map((el) => [el.dataset.keepScroll, el.scrollTop]);
  main.innerHTML = viewPos();
  document.body.classList.toggle('pos-sheet-open', !!state.posSheet && state.view === 'pos');
  wirePos();
  const focused = focusId ? document.getElementById(focusId) : (focusAttr ? document.querySelector(focusAttr) : null);
  if (focused && focused.tagName !== 'SELECT') {
    focused.focus();
    try { if (start !== null && focused.setSelectionRange) focused.setSelectionRange(start, end); } catch { /* not a text input */ }
  }
  for (const [key, top] of scrolls) {
    const el = document.querySelector(`[data-keep-scroll="${key}"]`);
    if (el) el.scrollTop = top;
  }
  // A barcode scanner must work right after any action: when nothing is being
  // typed in, keep the scanner input ready. On phones this would pop the
  // keyboard and jump to the top, so leave the screen where the user is.
  if (state.view === 'pos' && !$modal.innerHTML && !compactPos()) {
    const now = document.activeElement;
    if (!now || now === document.body || now.tagName === 'SELECT') document.getElementById('scan-input')?.focus();
  }
}


function compactPos() {
  try {
    return window.innerWidth <= 899 || window.matchMedia('(pointer: coarse)').matches;
  } catch { return window.innerWidth <= 899; }
}

// The handheld order sheet opens over the product list and closes back to it.
function setPosSheet(open) {
  state.posSheet = !!open;
  if (!state.posSheet) state.focusScan = false;
  document.querySelector('.pos-screen')?.classList.toggle('pos-sheet-open', state.posSheet);
  document.body.classList.toggle('pos-sheet-open', state.posSheet && state.view === 'pos');
}
function posSheetMore() {
  const act = (id, label, off = false) => `<button type="button" class="btn line" data-sheet-act="${id}"${off ? ' disabled' : ''}>${esc(label)}</button>`;
  const actions = [
    act('pos-new', t('pos_new_invoice')),
    act('pos-reprint', t('pos_reprint_last'), !state.lastSale?.sale),
    act('pos-cash', t('pos_drawer')),
    act('pos-prev', t('pos_prev_invoices')),
    act('pos-handover', state.lang === 'ar' ? 'تسليم الصندوق' : 'Handover'),
    act('pos-eod', state.lang === 'ar' ? 'إغلاق اليوم' : 'End of day'),
    act('pos-help', t('pos_shortcuts')),
    act('pos-close', t('pos_close_screen')),
  ];
  openModal(`<h2>${t('pos_more_options')}</h2>
    <div class="pos-sheet-menu">${actions.join('')}</div>
    <div class="row" style="margin-top:12px"><button type="button" class="btn line grow" id="psm-close">${t('close')}</button></div>`);
  document.getElementById('psm-close')?.addEventListener('click', closeModal);
  document.querySelectorAll('[data-sheet-act]').forEach((b) => b.addEventListener('click', () => {
    const target = document.getElementById(b.dataset.sheetAct);
    closeModal();
    target?.click();
  }));
}

function lineEditForm(i) {
  const l = state.cart[i];
  if (!l) return;
  const p = state.products.find((x) => x.id === l.id) || {};
  const name = state.lang === 'ar' ? (l.name_ar || p.name_ar || '') : (l.name_en || l.name_ar || p.name_en || p.name_ar || '');
  const canPrice = can('sales.discount');
  const canDiscount = can('sales.discount');
  openModal(`<h2>${t('pos_edit_price')}</h2>
    <p class="muted">${esc(name)}</p>
    <label class="field"><span>${t('price')}</span><input id="le-price" type="number" min="0" step="0.01" inputmode="decimal" value="${money(l.price)}" ${canPrice ? '' : 'disabled'}></label>
    <label class="field"><span>${t('pos_col_disc')} %</span><input id="le-disc" type="number" min="0" max="100" step="1" inputmode="numeric" value="${Number(l.discount) || ''}" placeholder="0" ${canDiscount ? '' : 'disabled'}></label>
    <label class="field"><span>${t('pos_note')}</span><input id="le-note" maxlength="200" value="${esc(l.note || '')}" placeholder="${t('pos_add_note')}"></label>
    ${!canPrice ? `<p class="muted" style="font-size:12px">${t('pos_permission_price')}</p>` : ''}
    <div class="row" style="margin-top:14px"><button type="button" class="btn grow" id="le-save">${t('save')}</button><button type="button" class="btn line" id="le-cancel">${t('cancel')}</button></div>`);
  document.getElementById('le-cancel')?.addEventListener('click', closeModal);
  document.getElementById('le-save')?.addEventListener('click', () => {
    if (canPrice) {
      const value = toHalalas(document.getElementById('le-price')?.value ?? '');
      l.price = value;
      l.priceCustom = value !== (Number(p.price) || 0);
    }
    if (canDiscount) l.discount = Math.max(0, Math.min(100, Number(document.getElementById('le-disc')?.value) || 0));
    l.note = String(document.getElementById('le-note')?.value || '').trim().slice(0, 200);
    closeModal(); refreshPos();
  });
  ['le-price', 'le-disc', 'le-note'].forEach((id) => document.getElementById(id)?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); document.getElementById('le-save')?.click(); }
  }));
  if (canPrice) setTimeout(() => { const input = document.getElementById('le-price'); if (input) { input.focus(); input.select(); } }, 40);
}

function lineNoteForm(i) {
  const l = state.cart[i]; if (!l) return;
  openModal(`<h2>${t('pos_note')}</h2>
    <label class="field"><span>${t('pos_col_note')}</span><input id="ln-note" maxlength="200" value="${esc(l.note || '')}" placeholder="${t('pos_add_note')}"></label>
    <div class="row" style="margin-top:14px"><button class="btn grow" id="ln-save">${t('save')}</button><button class="btn line" id="ln-cancel">${t('cancel')}</button></div>`);
  document.getElementById('ln-cancel').addEventListener('click', closeModal);
  document.getElementById('ln-save').addEventListener('click', () => {
    l.note = document.getElementById('ln-note').value.trim().slice(0, 200);
    closeModal(); refreshPos();
  });
  setTimeout(() => document.getElementById('ln-note')?.focus(), 30);
}

function editLineValue(kind) {
  let i = state.posActive;
  if (i < 0 && state.posSel.length) i = state.cart.findIndex((x) => x.id === state.posSel[0]);
  const l = state.cart[i];
  if (!l) { toast(t('pos_select_item_first'), true); return; }
  if (kind === 'price' && !can('sales.discount')) { toast(t('pos_permission_price'), true); return; }
  const decimalQty = kind === 'qty' && isWeightUnit(l.unit || state.products.find((p) => p.id === l.id)?.unit);
  const value = kind === 'qty' ? fmtQty(l.qty) : money(l.price);
  openModal(`<h2>${kind === 'qty' ? t('pos_edit_qty') : t('pos_edit_price')}</h2>
    <p class="muted">${esc(state.lang === 'ar' ? l.name_ar : l.name_en || l.name_ar)}</p>
    <label class="field"><span>${kind === 'qty' ? t('qty') : t('unit_price')}</span>
      <input id="ev-value" type="number" min="${kind === 'qty' ? (decimalQty ? 0.001 : 1) : 0}" step="${kind === 'qty' ? (decimalQty ? 0.001 : 1) : 0.01}" value="${value}"></label>
    <div class="row" style="margin-top:14px"><button class="btn grow" id="ev-save">${t('save')}</button><button class="btn line" id="ev-cancel">${t('cancel')}</button></div>`);
  document.getElementById('ev-cancel').addEventListener('click', closeModal);
  document.getElementById('ev-save').addEventListener('click', () => {
    const input = document.getElementById('ev-value').value;
    if (kind === 'qty') l.qty = normalizeQty(l, input);
    else { l.price = toHalalas(input); l.priceCustom = true; }
    closeModal(); refreshPos();
  });
  setTimeout(() => { const input = document.getElementById('ev-value'); if (input) { input.focus(); input.select(); } }, 30);
}

function multiEditForm() {
  if (!state.posSel.length) return;
  openModal(`<h2>${t('pos_multi_edit')}</h2>
    <p class="muted">${state.posSel.length} ${t('pos_selected')}</p>
    <div class="err" id="me-err" hidden></div>
    <label class="field"><span>${t('price')}</span><input id="me-price" type="number" min="0" step="0.01" placeholder="-" ${can('sales.discount') ? '' : 'disabled'}></label>
    <label class="field"><span>${t('pos_col_disc')} %</span><input id="me-disc" type="number" min="0" max="100" step="1" placeholder="-" ${can('sales.discount') ? '' : 'disabled'}></label>
    <label class="field"><span>${t('qty')}</span><input id="me-qty" type="number" min="1" max="999" placeholder="-"></label>
    <label class="field"><span>${t('pos_note')}</span><input id="me-note" maxlength="200" placeholder="${t('pos_add_note')}"></label>
    <div class="row" style="margin-top:14px"><button class="btn grow" id="me-save">${t('save')}</button><button class="btn line" id="me-cancel">${t('cancel')}</button></div>`);
  document.getElementById('me-cancel').addEventListener('click', closeModal);
  document.getElementById('me-save').addEventListener('click', () => {
    const price = document.getElementById('me-price').value;
    const disc = document.getElementById('me-disc').value;
    const qty = document.getElementById('me-qty').value;
    const note = document.getElementById('me-note').value.trim();
    state.cart.forEach((l) => {
      if (!state.posSel.includes(l.id)) return;
      if (price !== '' && can('sales.discount')) { l.price = toHalalas(price); l.priceCustom = true; }
      if (disc !== '' && can('sales.discount')) l.discount = Math.max(0, Math.min(100, Number(disc) || 0));
      if (qty !== '') l.qty = normalizeQty(l, qty);
      if (note) l.note = note;
    });
    closeModal(); refreshPos();
  });
}

function customerPicker() {
  const renderList = (term = '') => {
    const q = term.toLowerCase();
    const rows = state.customers.filter((c) => !q || `${c.name} ${c.phone || ''}`.toLowerCase().includes(q));
    return rows.length ? rows.map((c) => `<button class="pick-row" data-pick-customer="${c.id}">
      <span><b>${esc(c.name)}</b><small dir="ltr">${esc(c.phone || '')}</small></span>
      <span class="muted">${money(c.balance || 0)}</span></button>`).join('') : `<p class="muted">${t('no_data')}</p>`;
  };
  openModal(`<h2>${t('customer')}</h2>
    <input id="cp-search" class="grow" placeholder="${t('search_customer')}" style="width:100%;margin-bottom:10px">
    <div class="pick-list" id="cp-list">${renderList()}</div>
    <div class="row" style="margin-top:12px"><button class="btn line grow" id="cp-new">${t('add_customer')}</button><button class="btn line" id="cp-close">${t('close')}</button></div>`);
  const wire = () => document.querySelectorAll('[data-pick-customer]').forEach((b) => b.addEventListener('click', () => {
    state.cartCustomer = Number(b.dataset.pickCustomer); closeModal(); refreshPos();
  }));
  wire();
  document.getElementById('cp-search').addEventListener('input', (e) => {
    document.getElementById('cp-list').innerHTML = renderList(e.target.value); wire();
  });
  document.getElementById('cp-close').addEventListener('click', closeModal);
  document.getElementById('cp-new').addEventListener('click', () => customerForm((created) => {
    state.cartCustomer = created.id; closeModal(); refreshPos();
  }));
  setTimeout(() => document.getElementById('cp-search')?.focus(), 30);
}

async function holdCart(silent = false) {
  if (!state.cart.length) return false;
  try {
    const summary = cartSummary(state.cart, state.cartDiscount || 0, state.settings.store?.vat_enabled !== false);
    const count = state.cart.reduce((sum, l) => sum + l.qty, 0);
    const id = await api('POST', '/api/held', {
      label: `${count} ${t('pos_items')} · ${money(summary.total)}`,
      payload: {
        cart: state.cart, discount: state.cartDiscount || 0, customer_id: state.cartCustomer || null,
        note: state.cartNote || '', payment: state.cartPayment || 'cash', cashier: state.cashier || state.user?.name || '',
        split: state.cartSplit || {},
      },
      branch_id: state.branchId,
    });
    state.cart = []; state.cartDiscount = 0; state.cartCustomer = null; state.cartPaid = ''; state.cartSplit = {};
    state.cartNote = ''; state.cartPayment = 'cash'; state.posSel = []; state.posActive = -1;
    state.dashboard = null;
    if (!silent) toast(`${t('hold')} #${id.id || ''}`);
    return true;
  } catch (e) { toast(e.message, true); return false; }
}

async function holdAndNew() {
  if (!state.cart.length) return;
  const ok = await holdCart(true);
  if (!ok) return;
  toast(t('saved'));
  state.posSheet = false;
  state.focusScan = true;
  refreshPos();
}

function togglePosSidebar() {
  // On phones and small tablets the sidebar is a drawer. The hamburger in the
  // sell screen opens it; it must not toggle the desktop collapsed state.
  let narrow = false;
  try { narrow = window.matchMedia('(max-width: 900px)').matches; } catch { narrow = window.innerWidth <= 900; }
  if (narrow) {
    const sidebar = document.getElementById('sidebar');
    const scrim = document.getElementById('side-scrim');
    const open = !(sidebar && sidebar.classList.contains('open'));
    sidebar?.classList.toggle('open', open);
    scrim?.classList.toggle('show', open);
    document.getElementById('pos-side-toggle')?.setAttribute('aria-pressed', String(open));
    return;
  }
  setNavCollapsed(!state.sidebarHidden);
}

async function pendingInvoicesModal() {
  try {
    const res = await api('GET', `/api/held?branch=${state.branchId}`);
    const held = res.held || [];
    const rows = (list) => list.map((h) => {
      let payload = {};
      try { payload = typeof h.payload === 'string' ? JSON.parse(h.payload || '{}') : (h.payload && typeof h.payload === 'object' ? h.payload : {}); } catch { payload = {}; }
      const cart = Array.isArray(payload.cart) ? payload.cart : [];
      const summary = cartSummary(cart, payload.discount || 0, state.settings.store?.vat_enabled !== false);
      const items = cart.reduce((sum, l) => sum + (Number(l.qty) || 0), 0);
      const contents = cart.slice(0, 6).map((l) => `${l.qty}× ${state.lang === 'ar' ? l.name_ar : l.name_en || l.name_ar}`).join('، ');
      const canDelete = can('sales.void') || h.employee === (state.user?.name || 'owner');
      return `<div class="held-row" data-held-text="${esc(`${h.id} ${h.employee || ''} ${contents} ${payload.note || ''}`.toLowerCase())}">
        <div class="held-main"><b>#${h.id} · ${money(summary.total)}</b>
          <small>${t('pos_held_by')}: ${esc(h.employee || '-')} · ${fmtTime(h.ts)}</small>
          <small>${t('pos_held_contents')}: ${esc(contents || '-')}${cart.length > 6 ? '…' : ''}</small></div>
        <div class="held-meta"><span>${items} ${t('pos_items')}</span><span>${payName(payload.payment || 'cash')}</span></div>
        <div class="held-actions"><button class="btn sm" data-held="${h.id}">${t('resume')}</button>
          ${canDelete ? `<button class="btn line sm danger-text" data-held-del="${h.id}">${t('del')}</button>` : ''}</div>
      </div>`;
    }).join('');
    openModal(`<h2>${t('pos_pending')}</h2>
      <input id="held-search" style="width:100%;margin-bottom:10px" placeholder="${t('pos_held_search')}">
      <div class="held-list" id="held-list">${held.length ? rows(held) : `<p class="muted">${t('pos_no_held')}</p>`}</div>
      <div class="row" style="margin-top:12px"><button class="btn line grow" id="held-close">${t('close')}</button></div>`);
    document.getElementById('held-close').addEventListener('click', closeModal);
    document.getElementById('held-search').addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase();
      document.querySelectorAll('.held-row').forEach((row) => { row.hidden = !row.dataset.heldText.includes(q); });
    });
    document.querySelectorAll('[data-held]').forEach((b) => b.addEventListener('click', async () => {
      const row = held.find((h) => h.id === Number(b.dataset.held));
      if (!row) return;
      if (state.cart.length && !confirm(t('pos_resume_replaces'))) return;
      let payload = {};
      try { payload = typeof row.payload === 'string' ? JSON.parse(row.payload || '{}') : (row.payload && typeof row.payload === 'object' ? row.payload : {}); } catch { payload = {}; }
      if (state.cart.length) {
        const ok = await holdCart(true);
        if (!ok) return;
      }
      try { await api('DELETE', `/api/held/${row.id}?branch=${state.branchId}`); }
      catch (e) { toast(e.message, true); return; }
      state.cart = Array.isArray(payload.cart) ? payload.cart : [];
      state.cartDiscount = payload.discount || 0;
      state.cartCustomer = payload.customer_id || null;
      state.cartPayment = payload.payment || 'cash';
      state.cartSplit = payload.split && typeof payload.split === 'object' ? payload.split : {};
      state.cartNote = payload.note || '';
      state.cartPaid = ''; state.posSel = []; state.posActive = -1;
      state.focusScan = true;
      closeModal(); refreshPos();
    }));
    document.querySelectorAll('[data-held-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm(t('pos_held_delete_confirm'))) return;
      try { await api('DELETE', `/api/held/${b.dataset.heldDel}?branch=${state.branchId}`); closeModal(); pendingInvoicesModal(); }
      catch (e) { toast(e.message, true); }
    }));
  } catch (e) { toast(e.message, true); }
}

async function openCashPanel() {
  if (!can('reports.view')) { toast(t('pos_no_cash_access'), true); return; }
  try {
    if (!state.cash) await loadCash();
    const s = state.cash?.session;
    const reload = async () => {
      state.loaded.cash = false;
      await loadCash();
      if ($modal.innerHTML) closeModal();
      refreshPos();
    };
    openModal(`<h2>${t('pos_cash_fund')}</h2>
      ${s ? `<div class="cash-panel-head"><span class="pill">${t('pos_register_open')} · ${esc(s.register)}</span><b>${sar(s.expectedCash)}</b></div>
        <div class="cash-stats">
          <div><span>${t('opening')}</span><b>${sar(s.opening)}</b></div>
          <div><span>${t('cash_sales')}</span><b>${sar(s.cashSales)}</b></div>
          <div><span>${t('withdraw')}</span><b>${sar(s.withdrawals || 0)}</b></div>
          <div><span>${t('deposit')}</span><b>${sar(s.deposits || 0)}</b></div>
        </div>
        <div class="row" style="margin:12px 0">
          <button class="btn line grow" id="cp-deposit">${t('deposit')}</button>
          <button class="btn line grow" id="cp-withdraw" ${can('cash.withdraw') ? '' : 'disabled'}>${t('withdraw')}</button>
          <button class="btn line grow" id="cp-handover">${state.lang === 'ar' ? 'تسليم الصندوق' : 'Handover'}</button>
          <button class="btn grow" id="cp-close-reg" ${can('register.close') ? '' : 'disabled'}>${t('close_register')}</button>
        </div>
        ${s.moves?.length ? `<h3 class="sub-title">${t('pos_cash_moves')}</h3><div class="cash-moves">${s.moves.slice(-8).reverse().map((m) => `<div><span>${fmtTime(m.ts)} · ${esc(m.reason)}</span><b class="${m.amount < 0 ? 'neg' : 'pos'}">${sar(m.amount)}</b></div>`).join('')}</div>` : ''}`
      : `<div class="cash-closed"><b>${t('pos_register_closed')}</b><p class="muted">${t('no_register')}</p>
          <button class="btn" id="cp-open-reg">${t('pos_open_register')}</button></div>`}
      <div class="row" style="margin-top:14px"><button class="btn line grow" id="cp-done">${t('close')}</button></div>`);
    document.getElementById('cp-done').addEventListener('click', closeModal);
    document.getElementById('cp-deposit')?.addEventListener('click', () => cashMoveForm('deposit', reload));
    document.getElementById('cp-withdraw')?.addEventListener('click', () => cashMoveForm('withdraw', reload));
    document.getElementById('cp-handover')?.addEventListener('click', () => handoverForm(reload));
    document.getElementById('cp-close-reg')?.addEventListener('click', () => closeRegisterForm(reload));
    document.getElementById('cp-open-reg')?.addEventListener('click', () => openRegisterForm(reload));
  } catch (e) { toast(e.message, true); }
}

function openRegisterForm(done) {
  openModal(`<h2>${t('pos_open_register')}</h2><div class="err" id="or-err" hidden></div>
    <label class="field"><span>${t('opening')}</span><input id="or-opening" type="number" min="0" step="0.5" value="0"></label>
    <div class="row" style="margin-top:14px"><button class="btn grow" id="or-save">${t('pos_open_register')}</button><button class="btn line" id="or-cancel">${t('cancel')}</button></div>`);
  document.getElementById('or-cancel').addEventListener('click', closeModal);
  document.getElementById('or-save').addEventListener('click', async () => {
    try {
      await api('POST', '/api/cash/open', { opening: toHalalas(document.getElementById('or-opening').value), register: 'main', branch_id: state.branchId });
      closeModal(); await done();
    } catch (e) { modalError('or-err', e); }
  });
}

function reprintLastSale() {
  const last = state.lastSale;
  if (!last?.sale) return;
  if (printing && printing.getPreview && printing.getPreview('receipt')) showReceipt(last.sale, last.items, false);
  else printReceiptOffscreen(last.sale, last.items);
}
function f2Action() {
  if (state.cart.length) return checkout();
  if (state.lastSale?.sale) {
    reprintLastSale();
    return;
  }
  toast(t('pos_empty'), true);
}

async function previousInvoicesModal() {
  try {
    const to = todayStr();
    const from = dayKeyOf(Date.now() - 30 * 86400_000);
    const res = await api('GET', `/api/sales?from=${dayStart(from)}&to=${dayEnd(to)}&limit=100&branch=${state.branchId}`);
    const sales = res.sales || [];
    openModal(`<h2>${t('pos_prev_invoices')}</h2>
      <input id="prev-search" style="width:100%;margin-bottom:10px" placeholder="${t('search')}">
      <div class="prev-list">${sales.length ? sales.map((s) => `<div class="prev-row" data-sale-text="${esc(`${s.number} ${s.total} ${payName(s.payment)} ${s.cashier || ''}`.toLowerCase())}">
        <div><b>${esc(s.number)}</b><small>${fmtTime(s.ts)} · ${payName(s.payment)}</small></div>
        <span>${sar(s.total)}</span>
        <button class="btn sm" data-print-sale="${s.id}">${t('print')}</button>
        <button class="btn line sm" data-view-sale="${s.id}">${t('view')}</button>
      </div>`).join('') : `<p class="muted">${t('no_data')}</p>`}</div>
      <div class="row" style="margin-top:12px"><button class="btn line grow" id="prev-close">${t('close')}</button></div>`);
    document.getElementById('prev-close').addEventListener('click', closeModal);
    document.getElementById('prev-search').addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase();
      document.querySelectorAll('.prev-row').forEach((row) => { row.hidden = !row.dataset.saleText.includes(q); });
    });
    document.querySelectorAll('[data-print-sale],[data-view-sale]').forEach((b) => b.addEventListener('click', async () => {
      try {
        const detail = await api('GET', `/api/sales/${b.dataset.printSale || b.dataset.viewSale}`);
        showReceipt(detail.sale, detail.items);
      } catch (e) { toast(e.message, true); }
    }));
  } catch (e) { toast(e.message, true); }
}

function openQuickPalette() {
  const featureOf = { dashboard: 'dashboard', pos: 'pos', sales: 'sales', inventory: 'inventory', customers: 'sales',
    suppliers: 'sales', purchases: 'sales', expenses: 'sales', cash: 'sales', reports: 'dashboard', settings: 'settings' };
  const allowed = (view) => !state.features || state.features.includes(featureOf[view]);
  const go = (view) => () => {
    state.view = view;
    if (view === 'pos') state.focusScan = true;
    render();
  };
  const actions = [];
  if (allowed('pos')) actions.push({ label: t('pos'), hint: 'F1 to F11', run: go('pos') });
  if (allowed('dashboard')) actions.push({ label: t('dashboard'), hint: t('reports'), run: go('dashboard') });
  if (allowed('sales')) actions.push({ label: t('sales'), hint: t('pos_prev_invoices'), run: go('sales') });
  if (allowed('inventory')) actions.push({ label: t('inventory'), hint: t('products'), run: go('inventory') });
  if (allowed('customers')) actions.push({ label: t('customers'), hint: t('quick_add'), run: go('customers') });
  if (allowed('suppliers')) actions.push({ label: t('suppliers'), hint: t('purchases'), run: go('suppliers') });
  if (allowed('purchases')) actions.push({ label: t('purchases'), hint: t('suppliers'), run: go('purchases') });
  if (allowed('expenses')) actions.push({ label: t('expenses'), hint: t('reports'), run: go('expenses') });
  if (allowed('cash')) actions.push({ label: t('cash_register'), hint: t('pos_cash_fund'), run: go('cash') });
  if (allowed('reports')) actions.push({ label: t('reports'), hint: t('dashboard'), run: go('reports') });
  if (allowed('settings')) actions.push({ label: t('settings'), hint: t('settings_intro'), run: go('settings') });
  actions.push(
    { label: t('pos_pending'), hint: 'F4', run: pendingInvoicesModal },
    { label: t('pos_prev_invoices'), hint: 'F11', run: previousInvoicesModal },
    { label: t('pos_cash_fund'), hint: 'F1', run: openCashPanel },
    { label: t('pos_shortcuts'), hint: '?', run: shortcutsModal },
    { label: t('lang'), hint: state.lang === 'ar' ? 'English' : 'العربية', run: () => {
      state.lang = state.lang === 'ar' ? 'en' : state.lang === 'en' ? 'bn' : state.lang === 'bn' ? 'ur' : 'ar';
      localStorage.setItem('pos_lang', state.lang); render();
    } },
  );
  const button = (a, i) => `<button type="button" class="qp-item" data-qp="${i}">
    <span><b>${esc(a.label)}</b><small>${esc(a.hint)}</small></span><kbd>↵</kbd></button>`;
  openModal(`<div class="quick-palette">
    <div class="qp-head"><h2>${t('quick_actions')}</h2><kbd>Ctrl K</kbd></div>
    <input id="qp-search" autocomplete="off" placeholder="${t('search')}" aria-label="${t('quick_actions')}">
    <div class="qp-list" id="qp-list">${actions.map(button).join('')}<p class="qp-empty muted" hidden>${t('quick_actions_empty')}</p></div>
    <p class="qp-hint">${t('quick_actions_hint')}</p></div>`, 'quick-modal');
  const input = document.getElementById('qp-search');
  const items = [...document.querySelectorAll('[data-qp]')];
  const empty = document.querySelector('.qp-empty');
  let active = 0;
  const visible = () => items.filter((el) => !el.hidden);
  const paint = () => items.forEach((el) => el.classList.toggle('active', el === visible()[active]));
  const filter = () => {
    const q = input.value.trim().toLowerCase();
    items.forEach((el, i) => {
      const a = actions[i];
      el.hidden = !!q && !`${a.label} ${a.hint}`.toLowerCase().includes(q);
    });
    active = 0;
    if (empty) empty.hidden = visible().length > 0;
    paint();
  };
  const run = (el) => {
    if (!el) return;
    const action = actions[Number(el.dataset.qp)];
    closeModal();
    action?.run();
  };
  items.forEach((el) => el.addEventListener('click', () => run(el)));
  input.addEventListener('input', filter);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const list = visible();
      if (!list.length) return;
      active = (active + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
      paint();
      visible()[active]?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault(); run(visible()[active]);
    }
  });
  setTimeout(() => input.focus(), 30);
}

function shortcutsModal() {
  const rows = [
    ['F1', t('pos_new_invoice')], ['F2', t('hold')], ['F3', t('pos_apply_discount')], ['F4', t('pos_pending')],
    ['F5', t('pos_f2_hint')], ['F6', t('customer')], ['F7', t('payment')], ['F8', t('search')], ['F9', t('checkout')],
    ['Ctrl + Enter', t('pos_checkout_hint')], ['Ctrl + F', t('search')], ['Ctrl + B', t('pos_hide_menu')], ['?', t('pos_shortcuts')],
    ['Enter', t('add')], ['Esc', t('close')], ['Delete', t('remove')], ['↑ ↓', t('pos_nav_hint')],
  ];
  openModal(`<h2>${t('pos_shortcut_ref')}</h2>
    <table class="shortcut-table"><thead><tr><th>${t('pos_shortcut_key')}</th><th>${t('pos_shortcut_action')}</th></tr></thead>
      <tbody>${rows.map(([key, label]) => `<tr><td><kbd>${esc(key)}</kbd></td><td>${esc(label)}</td></tr>`).join('')}</tbody></table>
    <div class="row" style="margin-top:14px"><button class="btn grow" id="sc-close">${t('close')}</button></div>`);
  document.getElementById('sc-close').addEventListener('click', closeModal);
}

function closePosScreen() {
  state.view = 'dashboard';
  render();
}


function refreshPosGrid() {
  render();
  const s = document.getElementById('pos-search');
  if (s) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); }
}
function refreshTotals() { render(); }

async function submitSale(extra = {}, opts = {}) {
  if (state.checkoutBusy) return;
  state.checkoutBusy = true;
  const button = document.getElementById('checkout');
  const buttonLabel = button?.querySelector('span');
  if (button) button.disabled = true;
  if (buttonLabel) buttonLabel.textContent = t('pos_processing');
  try {
    if (!state.cart.length) throw new Error(t('pos_empty'));
    const payment = extra.payment || state.cartPayment || 'cash';
    const customerId = Number(state.cartCustomer) || null;
    if (payment === 'credit' && !customerId) throw new Error(t('customer_required'));
    const summary = cartSummary(state.cart, state.cartDiscount || 0, state.settings.store?.vat_enabled !== false);
    if (payment === 'cash' && state.cartPaid && toHalalas(state.cartPaid) > 0 && toHalalas(state.cartPaid) < summary.total)
      throw new Error(t('short_payment'));
    const body = {
      items: state.cart.map((l) => ({
        id: l.id, qty: roundQty(l.qty), discount: Number(l.discount) || 0, note: l.note || '',
        ...(l.priceCustom ? { price: l.price } : {}),
      })),
      discount: state.cartDiscount || 0,
      payment,
      customer_id: customerId,
      branch_id: state.branchId,
      note: state.cartNote || '',
      ...extra,
    };
    if (payment === 'cash' && state.cartPaid) {
      const paid = toHalalas(state.cartPaid);
      if (paid > 0) body.paid = paid;
    }
    body.client_ref = newRef();
    let res;
    try {
      res = await api('POST', '/api/sales', body);
    } catch (e) {
      if (!e.offline) throw e;
      const store = state.settings.store || {};
      const ar = state.lang === 'ar';
      // Offline operation is configurable per store. Only eligible sales are queued.
      if (store.offline_enabled === false) throw new Error(setupText('البيع بدون إنترنت غير مفعل لهذا المتجر.', 'Offline sales are disabled for this store.'));
      if (payment === 'credit') throw new Error(setupText('البيع الآجل يحتاج اتصالاً بالإنترنت.', 'Credit sales need an internet connection.'));
      if (store.offline_cash_only !== false && payment !== 'cash') throw new Error(setupText('بدون إنترنت، الدفع النقدي فقط مسموح.', 'While offline, only cash payments are allowed.'));
      for (const l of state.cart) {
        const prod = state.products.find((p) => p.id === l.id);
        if (prod && !store.allow_negative && (Number(prod.stock) || 0) < l.qty)
          throw new Error(ar ? `${prod.name_ar || prod.name_en}: المخزون ${prod.stock} فقط.` : `${prod.name_en || prod.name_ar} has only ${prod.stock} left.`);
      }
      return saveSaleOffline(body, summary);
    }
    state.lastSale = { sale: res.sale, items: res.items };
    // Take the sold quantities off the on-screen stock now, so the next bill can
    // start before the catalogue refresh finishes.
    for (const l of state.cart) {
      const prod = state.products.find((x) => x.id === l.id);
      if (prod) prod.stock = roundQty((Number(prod.stock) || 0) - l.qty);
    }
    state.cart = []; state.cartDiscount = 0; state.cartCustomer = null; state.cartPaid = ''; state.cartSplit = {};
    state.cartPayment = 'cash'; state.cartNote = ''; state.posSel = []; state.posActive = -1;
    state.posSheet = false;
    state.report = null; state.dashboard = null; state.loaded = {}; state.focusScan = true;
    // Draw the cleared sale screen at once. refreshPos() keeps the scan box ready.
    refreshPos();
    if (opts.silentReceipt) toast(t('sale_completed'));
    else if (printing && printing.getPreview && printing.getPreview('receipt')) {
      showReceipt(res.sale, res.items, false);
    } else if (state.settings.receipt?.auto_print !== false) {
      // Background print: no preview window during the sale.
      printReceiptOffscreen(res.sale, res.items).catch(() => {});
    } else {
      toast(t('sale_completed'));
    }
    // The completed bill is no longer an open draft.
    try { recovery?.clear(); } catch { /* ignore */ }
    // Refresh products, settings, customers and suppliers after the screen is ready.
    refreshAfterSale();
  } catch (e) {
    toast(e.message, true);
    if (button) button.disabled = false;
  } finally {
    state.checkoutBusy = false;
    if (button && document.body.contains(button)) {
      button.disabled = !state.cart.length;
      if (buttonLabel) buttonLabel.textContent = t('checkout');
    }
  }
}
function refreshAfterSale() {
  // Background refresh of products, settings, customers and suppliers. It must
  // never hold up the next sale and never take focus from the cashier.
  loadData().then((fresh) => {
    if (fresh === false || !state.authed || state.view !== 'pos') return;
    const active = document.activeElement;
    const scan = document.getElementById('scan-input');
    // refreshPos() rebuilds the sale screen. Only do it at the scan box or the
    // page, so a half-typed field is not touched.
    if (!active || active === document.body || active === scan) refreshPos();
  }).catch(() => { /* keep the optimistic data until the next refresh */ });
}
// The Android app merges cloud products and customers into its local database in
// the background. Redraw the open screen so the cashier sees the new data at
// once, without closing forms or losing the current search.
let cloudRefreshBusy = false;
let cloudRefreshTries = 0;
function refreshAfterCloudMerge() {
  if (!state.authed || !state.dataReady || state.needsOnboarding || state.onlineReadOnly) return;
  if (cloudRefreshBusy) {
    if (cloudRefreshTries++ < 5) setTimeout(refreshAfterCloudMerge, 250);
    return;
  }
  cloudRefreshBusy = true;
  loadData().then((fresh) => {
    cloudRefreshBusy = false;
    if (!state.authed || !state.dataReady) return;
    if (fresh === false) {
      // Another refresh started meanwhile: wait for it, then redraw.
      if (cloudRefreshTries++ < 5) setTimeout(refreshAfterCloudMerge, 250);
      return;
    }
    cloudRefreshTries = 0;
    if (state.view === 'pos') {
      if (!$modal.innerHTML) refreshPos();
      return;
    }
    if (!$modal.innerHTML && state.view !== 'settings' && state.view !== 'advanced') render();
  }).catch(() => { cloudRefreshBusy = false; });
}
window.addEventListener('sns-basic-synced', () => { cloudRefreshTries = 0; refreshAfterCloudMerge(); });
function saveSaleOffline(body, summary) {
  const lines = state.cart.map((l) => `${state.lang === 'ar' ? l.name_ar : l.name_en} x${l.qty}`);
  enqueue({ at: Date.now(), body: { ...body, note: [body.note, `offline ${new Date().toTimeString().slice(0, 5)}`].filter(Boolean).join(' | ') }, total: summary.total, lines });
  // Keep the on-screen stock honest until the sale reaches the store.
  for (const l of state.cart) {
    const prod = state.products.find((x) => x.id === l.id);
    if (prod && typeof prod.stock === 'number') prod.stock -= l.qty;
  }
  const paid = Number(body.paid) || 0;
  const change = body.payment === 'cash' && paid > summary.total ? paid - summary.total : 0;
  state.cart = []; state.cartDiscount = 0; state.cartCustomer = null; state.cartPaid = ''; state.cartSplit = {};
  state.cartPayment = 'cash'; state.cartNote = ''; state.posSel = []; state.posActive = -1;
  state.posSheet = false;
  render();
  offline?.paint();
  const ar = state.lang === 'ar';
  openModal(`<h2>${setupText('تم حفظ البيع بدون إنترنت', 'Sale saved offline')}</h2>
    <p>${setupText('الإجمالي', 'Total')}: <b>${sar(summary.total)}</b>${change ? `<br>${setupText('الباقي للعميل', 'Change due')}: <b>${sar(change)}</b>` : ''}</p>
    <p class="muted">${setupText('سيصدر النظام الفاتورة الرسمية مع رمز الزكاة والضريبة تلقائياً عند عودة الإنترنت. سلم العميل إيصالاً مؤقتاً فقط.', 'The official invoice with its ZATCA QR code is issued automatically once the connection returns. Give the customer a provisional receipt only.')}</p>
    <button class="btn" id="off-ok">${setupText('تم', 'Done')}</button>`);
  document.getElementById('off-ok').addEventListener('click', closeModal);
}
function checkout(opts = {}) {
  if (state.checkoutBusy) return;
  if (!state.cart.length) { toast(t('pos_empty'), true); return; }
  if ((state.cartPayment || 'cash') === 'split') {
    const summary = cartSummary(state.cart, state.cartDiscount || 0, state.settings.store?.vat_enabled !== false);
    const payments = splitPayments(summary.total);
    if (!payments.length || payments.reduce((a, p2) => a + p2.amount, 0) < summary.total) { toast(t('short_payment'), true); return; }
    return submitSale({ payment: 'split', payments }, opts);
  }
  return submitSale({}, opts);
}

const SPLIT_METHODS = ['cash', 'card', 'mada', 'transfer'];
function splitPayments(total) {
  const vals = state.cartSplit || {};
  const list = SPLIT_METHODS.map((m) => ({ method: m, amount: toHalalas(vals[m] || '') })).filter((p2) => p2.amount > 0);
  const sum = list.reduce((a, p2) => a + p2.amount, 0);
  // Any remaining amount always goes to cash, even when part of the cash was already typed.
  const rest = Math.max(0, total - sum);
  if (rest > 0) {
    const cash = list.find((p2) => p2.method === 'cash');
    if (cash) cash.amount += rest;
    else list.unshift({ method: 'cash', amount: rest });
  }
  return list;
}
function splitState(total) {
  const vals = state.cartSplit || {};
  const entered = SPLIT_METHODS.reduce((a, m) => a + toHalalas(vals[m] || ''), 0);
  const rest = Math.max(0, total - entered);
  return { entered, rest, over: Math.max(0, entered - total) };
}
function splitBlock(total) {
  const vals = state.cartSplit || {};
  const st = splitState(total);
  return `<div class="split-box">
    <div class="split-grid">${SPLIT_METHODS.map((m) => `<label class="field"><span>${payName(m)}</span>
      <div class="split-in"><input class="split-amt" data-method="${m}" type="number" min="0" step="0.5" inputmode="decimal" value="${esc(vals[m] || '')}" placeholder="${money(st.rest)}">
      <button type="button" class="btn line sm split-fill" data-method="${m}" title="${t('fill_rest')}">=</button></div></label>`).join('')}</div>
    <div class="split-rest ${st.rest ? 'due' : 'ok'}"><span id="split-rest-label">${t(st.over ? 'change' : 'remaining')}</span><b id="split-rest-val">${sar(st.over || st.rest)}</b></div>
    <div class="muted split-hint">${t('split_rest_hint')}</div>
  </div>`;
}
function bindSplit() {
  const inputs = [...document.querySelectorAll('.split-amt')];
  if (!inputs.length) return;
  const total = cartSummary(state.cart, state.cartDiscount || 0, state.settings.store?.vat_enabled !== false).total;
  const refresh = () => {
    const st = splitState(total);
    inputs.forEach((i) => { i.placeholder = money(st.rest); });
    const box = document.querySelector('.split-rest');
    if (box) box.className = `split-rest ${st.rest ? 'due' : 'ok'}`;
    document.getElementById('split-rest-label').textContent = t(st.over ? 'change' : 'remaining');
    document.getElementById('split-rest-val').innerHTML = sar(st.over || st.rest);
  };
  inputs.forEach((i) => i.addEventListener('input', () => {
    state.cartSplit = { ...(state.cartSplit || {}), [i.dataset.method]: i.value };
    refresh();
  }));
  document.querySelectorAll('.split-fill').forEach((b) => b.addEventListener('click', () => {
    const m = b.dataset.method;
    const others = SPLIT_METHODS.filter((x) => x !== m).reduce((a, x) => a + toHalalas((state.cartSplit || {})[x] || ''), 0);
    const amt = Math.max(0, total - others);
    state.cartSplit = { ...(state.cartSplit || {}), [m]: amt ? (amt / 100).toFixed(2) : '' };
    const input = inputs.find((i) => i.dataset.method === m);
    input.value = state.cartSplit[m];
    refresh();
  }));
}

function customerForm(done) {
  openModal(`
    <h2>${t('quick_add')}</h2>
    <div class="err" id="qc-err" hidden></div>
    <label class="field"><span class="req">${t('name')}</span><input id="qc-name"></label>
    <label class="field"><span>${t('phone')}</span><input id="qc-phone" dir="ltr"></label>
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="qc-save">${t('save')}</button>
      <button class="btn line" id="qc-cancel">${t('cancel')}</button>
    </div>`);
  document.getElementById('qc-cancel').addEventListener('click', closeModal);
  document.getElementById('qc-save').addEventListener('click', async () => {
    try {
      const res = await api('POST', '/api/customers', {
        name: document.getElementById('qc-name').value.trim(),
        phone: document.getElementById('qc-phone').value.trim(),
      });
      await loadData();
      closeModal();
      if (done) done(res.customer); else render();
    } catch (e) { modalError('qc-err', e); }
  });
}

// ---------- receipt ----------
// 2026-11-25T23:32:50+03:00 -> 25/11/2026 23:32 (Riyadh time, as stamped on the invoice)
function receiptDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(iso || ''));
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : String(iso || '');
}
function receiptDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso || '');
}
function receiptClock(iso) {
  const m = /^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2})/.exec(String(iso || ''));
  if (!m) return '';
  const hour = Number(m[1]);
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 || 12;
  return `${String(h12).padStart(2, '0')}:${m[2]} ${suffix}`;
}
// Code 39 is used for the invoice-number barcode because it is reliable on
// thermal printers and only needs the characters used by invoice numbers.
const CODE39 = {
  '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn', '4': 'nnnwwnnnw',
  '5': 'wnnwwnnnn', '6': 'nnwwwnnnn', '7': 'nnnwnnwnw', '8': 'wnnwnnwnn', '9': 'nnwwnnwnn',
  'A': 'wnnnnwnnw', 'B': 'nnwnnwnnw', 'C': 'wnwnnwnnn', 'D': 'nnnnwwnnw', 'E': 'wnnnwwnnn',
  'F': 'nnwnwwnnn', 'G': 'nnnnnwwnw', 'H': 'wnnnnwwnn', 'I': 'nnwnnwwnn', 'J': 'nnnnwwwnn',
  'K': 'wnnnnnnww', 'L': 'nnwnnnnww', 'M': 'wnwnnnnwn', 'N': 'nnnnwnnww', 'O': 'wnnnwnnwn',
  'P': 'nnwnwnnwn', 'Q': 'nnnnnnwww', 'R': 'wnnnnnwwn', 'S': 'nnwnnnwwn', 'T': 'nnnnwnwwn',
  'U': 'wwnnnnnnw', 'V': 'nwwnnnnnw', 'W': 'wwwnnnnnn', 'X': 'nwnnwnnnw', 'Y': 'wwnnwnnnn',
  'Z': 'nwwnwnnnn', '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', '$': 'nwnwnwnnn',
  '/': 'nwnwnnnwn', '+': 'nwnnnwnwn', '%': 'nnnwnwnwn', '*': 'nwnnwnwnn',
};
function barcodeSvg(text) {
  const raw = String(text ?? '').toUpperCase().replace(/[^0-9A-Z\-. $/+%]/g, '').slice(0, 40);
  if (!raw) return '';
  let cursor = 10;
  const bars = [];
  for (const ch of `*${raw}*`) {
    const pattern = CODE39[ch];
    if (!pattern) continue;
    for (let i = 0; i < 9; i++) {
      const width = pattern[i] === 'w' ? 3 : 1;
      if (i % 2 === 0) bars.push(`<rect x="${cursor}" y="0" width="${width}" height="100"/>`);
      cursor += width;
    }
    cursor += 1;
  }
  const width = cursor + 10;
  return `<svg class="r-barcode" viewBox="0 0 ${width} 100" preserveAspectRatio="none" role="img" aria-label="${esc(raw)}"><rect width="${width}" height="100" fill="#fff"/><g fill="#000">${bars.join('')}</g></svg>`;
}
function receiptMargins(settings) {
  const r = settings?.receipt || {};
  const m = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(20, Math.round(n * 10) / 10)) : 0; };
  return { t: m(r.margin_top), r: m(r.margin_right), b: m(r.margin_bottom), l: m(r.margin_left) };
}
function receiptHtml(sale, items, settings) {
  const r = settings.receipt || {};
  const seller = settings.seller || {};
  const isA4 = r.width === 'a4';
  const w = isA4 ? 'wa4 a4-sheet' : (r.width === '58' ? 'w58' : 'w80');
  const f = r.font === 's' ? 'f-s' : r.font === 'l' ? 'f-l' : r.font === 'xl' ? 'f-xl' : r.font === 'xxl' ? 'f-xxl' : '';
  const lang = ['ar', 'en'].includes(r.lang) ? r.lang : state.lang;
  const margins = receiptMargins(settings);
  const marginStyle = `--rm-t:${margins.t}mm;--rm-r:${margins.r}mm;--rm-b:${margins.b}mm;--rm-l:${margins.l}mm`;
  const rt = (k) => T[lang][k] ?? k;
  const customer = sale.customer_id ? (state.customers || []).find((c) => c.id === sale.customer_id) : null;
  const branch = (state.branches || []).find((b) => b.id === sale.branch_id);
  const logo = seller.logo;
  const email = seller.email || settings.store?.email || '';
  const invoiceNo = sale.draft ? rt('pos_draft') : sale.number;
  const nameOf = (i) => lang === 'ar' ? i.name_ar : i.name_en || i.name_ar;
  const align = ['start', 'end'].includes(r.align) ? r.align : 'center';
  const spacing = ['tight', 'wide'].includes(r.spacing) ? r.spacing : 'normal';
  const logoPos = ['start', 'end'].includes(r.logo_pos) ? r.logo_pos : 'center';
  const showCashier = r.show_cashier !== false;
  const cashierName = String(sale.cashier || sale.employee || '').trim();
  const cashierPos = ['left', 'right'].includes(r.cashier_pos) ? r.cashier_pos : 'center';
  const rows = items.map((i) => `
    <tr><td class="r-prod">${esc(nameOf(i))}${r.show_item_sku && i.sku ? `<br><small>${esc(i.sku)}</small>` : ''}</td>
    <td class="r-qty">${i.qty}</td><td class="r-unit">${money(i.price)}</td>
    <td class="r-line">${money(i.line_total)}</td><td class="r-cur"></td></tr>`).join('');
  const payLabel = payName(sale.payment || 'cash', lang);
  const branchName = branch?.name || seller.branch_name || '';
  const address = seller.address || [seller.street, seller.district, seller.city].filter(Boolean).join('، ');
  const showVat = r.show_vat_lines !== false && sale.vat > 0;
  const net = sale.net ?? Math.max(0, (sale.total || 0) - (sale.vat || 0));
  const legal = [
    r.show_vat_no && seller.vat ? `<span>${esc(rt('vat_no'))}: <bdi dir="ltr">${esc(seller.vat)}</bdi></span>` : '',
    r.show_crn && seller.crn ? `<span>${esc(rt('crn'))}: <bdi dir="ltr">${esc(seller.crn)}</bdi></span>` : '',
  ].filter(Boolean).join('<i></i>');
  const barcodeSource = String(sale.draft ? 'DRAFT' : sale.number || '').trim();
  const barcodeText = barcodeSource.toUpperCase().replace(/[^0-9A-Z\-. $/+%]/g, '').trim().slice(0, 40);
  const barcode = r.show_barcode === true && barcodeText ? barcodeSvg(barcodeText) : '';
  const thankYouText = (lang === 'ar' ? r.thank_you_ar || r.footer_ar : r.thank_you_en || r.footer_en) || '';
  const thankYou = r.show_thank_you !== false ? thankYouText : '';
  const thankYouPos = ['left', 'right'].includes(r.thank_you_pos) ? r.thank_you_pos : 'center';
  const invoiceTitle = rt(lang === 'en' ? 'simplified_en' : 'simplified');
  const phone = r.phone || seller.phone || settings.store?.phone || '';
  const classes = `receipt ${w} ${f} r-align-${align} r-space-${spacing} r-layout-${esc(r.layout || 'classic')} ${items.length > 24 ? 'r-dense' : ''}`;

  if (isA4) {
    const contact = [
      r.show_address && address ? `<div>${esc(address)}</div>` : '',
      r.show_phone && phone ? `<div dir="ltr">${esc(phone)}</div>` : '',
      r.show_email && email ? `<div dir="ltr">${esc(email)}</div>` : '',
    ].filter(Boolean).join('');
    const legalA4 = [
      r.show_vat_no && seller.vat ? `<span>${esc(rt('vat_no'))}: <bdi dir="ltr">${esc(seller.vat)}</bdi></span>` : '',
      r.show_crn && seller.crn ? `<span>${esc(rt('crn'))}: <bdi dir="ltr">${esc(seller.crn)}</bdi></span>` : '',
    ].filter(Boolean).join('<i></i>');
    const partyCells = [];
    if (r.show_branch && branchName) partyCells.push([rt('branch'), branchName]);
    if (showCashier && cashierName) partyCells.push([rt('cashier'), cashierName, `a4-cashier-${cashierPos}`]);
    if (r.show_customer && customer) partyCells.push([rt('customer'), customer.name]);
    if (sale.note) partyCells.push([rt('notes'), sale.note]);
    const payments = [];
    if (r.show_payment) {
      payments.push([rt('payment'), payLabel]);
      if (sale.payment !== 'credit' && sale.paid) payments.push([rt('paid'), money(sale.paid)]);
      if (sale.change_due) payments.push([rt('change'), money(sale.change_due)]);
    }
    if (sale.payment === 'credit') payments.push([rt('credit'), money(sale.total)]);
    return `
  <div class="${classes} sns-invoice-a4" dir="${lang === 'ar' ? 'rtl' : 'ltr'}" style="${marginStyle}">
    <header class="a4-head">
      <div class="a4-brand">
        ${r.show_logo && logo ? `<div class="a4-logo"><img src="${esc(logo)}" alt="${esc(seller.name || '')}"></div>` : ''}
        <div class="a4-name">${esc(seller.name || '')}</div>
        ${(lang === 'ar' ? r.header_ar : r.header_en) ? `<div class="a4-tag">${esc(lang === 'ar' ? r.header_ar : r.header_en)}</div>` : ''}
        ${contact ? `<div class="a4-contact">${contact}</div>` : ''}
        ${legalA4 ? `<div class="a4-legal">${legalA4}</div>` : ''}
      </div>
      <div class="a4-doc">
        <div class="a4-doc-type">${esc(invoiceTitle)}</div>
        <div class="a4-doc-number"><span>${esc(rt('number'))}</span><b>${esc(invoiceNo)}</b></div>
        ${barcode ? `<div class="a4-barcode">${barcode}<small dir="ltr">${esc(barcodeText)}</small></div>` : ''}
        <div class="a4-meta">
          <div><span>${esc(rt('date'))}</span><b><bdi dir="ltr">${esc(receiptDay(sale.iso))}</bdi></b></div>
          <div><span>${esc(rt('time'))}</span><b><bdi dir="ltr">${esc(receiptClock(sale.iso))}</bdi></b></div>
          ${r.show_hijri && sale.hijri ? `<div class="a4-meta-wide"><span>${esc(rt('hijri'))}</span><b>${esc(sale.hijri)}</b></div>` : ''}
        </div>
      </div>
    </header>
    ${partyCells.length ? `<section class="a4-parties">${partyCells.map(([label, value, cls = '']) => `<div class="${cls}"><span>${esc(label)}</span><b>${esc(value)}</b></div>`).join('')}</section>` : ''}
    <table class="a4-items">
      <thead><tr><th class="a4-num">#</th><th>${esc(rt('product'))}</th><th class="a4-qty">${esc(rt('qty'))}</th>
        <th class="a4-unit">${esc(rt('unit_price'))}</th><th class="a4-line">${esc(rt('line_total'))}</th><th class="a4-cur"></th></tr></thead>
      <tbody>${items.map((i, index) => `<tr><td class="a4-num">${index + 1}</td>
        <td class="a4-prod">${esc(nameOf(i))}${r.show_item_sku && i.sku ? `<small>${esc(i.sku)}</small>` : ''}</td>
        <td class="a4-qty">${i.qty}</td><td class="a4-unit">${money(i.price)}</td><td class="a4-line">${money(i.line_total)}</td><td class="a4-cur"></td></tr>`).join('')}</tbody>
    </table>
    <div class="a4-bottom">
      <div class="a4-side">
        ${payments.length ? `<div class="a4-payment">${payments.map(([label, value]) => `<div><span>${esc(label)}</span><b>${esc(value)}</b></div>`).join('')}</div>` : ''}
        ${sale.qr ? `<div class="a4-qr">${qrSvg(sale.qr)}</div>` : ''}
      </div>
      <table class="a4-totals"><tbody>
        <tr><td>${esc(rt('receipt_items_total'))}</td><td class="a4-amount">${money(sale.gross)}</td><td class="a4-cur"></td></tr>
        ${sale.discount ? `<tr><td>${esc(rt('discount_l'))}</td><td class="a4-amount">-${money(sale.discount)}</td><td class="a4-cur"></td></tr>` : ''}
        ${showVat ? `<tr><td>${esc(rt('receipt_subtotal'))}</td><td class="a4-amount">${money(net)}</td><td class="a4-cur"></td></tr>` : ''}
        ${showVat ? `<tr><td>${esc(rt('receipt_vat'))}</td><td class="a4-amount">${money(sale.vat)}</td><td class="a4-cur"></td></tr>` : ''}
        <tr class="grand"><td>${esc(rt(showVat ? 'receipt_total' : 'total'))}</td><td class="a4-amount">${money(sale.total)}</td><td class="a4-cur">${riyal()}</td></tr>
      </tbody></table>
    </div>
    ${thankYou || sale.status === 'voided' ? `<footer class="a4-footer">
      ${thankYou ? `<div class="a4-thanks a4-thanks-${thankYouPos}">${esc(thankYou)}</div>` : ''}
      ${sale.status === 'voided' ? `<div class="a4-void">${esc(rt('voided'))}</div>` : ''}
    </footer>` : ''}
  </div>`;
  }

  return `
  <div class="${classes} sns-receipt-80" dir="${lang === 'ar' ? 'rtl' : 'ltr'}" style="${marginStyle}">
    <div class="r-head r-logo-${logoPos}">
      ${r.show_logo && logo ? `<div class="r-logo"><img src="${esc(logo)}" alt="${esc(seller.name || '')}"></div>` : ''}
      <div class="r-name">${esc(seller.name || '')}</div>
      ${(lang === 'ar' ? r.header_ar : r.header_en) ? `<div class="r-tag">${esc(lang === 'ar' ? r.header_ar : r.header_en)}</div>` : ''}
      ${(r.show_address && address) || (r.show_phone && phone) || (r.show_email && email) ? `<div class="r-contact">
        ${r.show_address && address ? `<div>${esc(address)}</div>` : ''}
        ${r.show_phone && phone ? `<div dir="ltr">${esc(phone)}</div>` : ''}
        ${r.show_email && email ? `<div dir="ltr">${esc(email)}</div>` : ''}
      </div>` : ''}
      ${legal ? `<div class="r-legal">${legal}</div>` : ''}
    </div>
    <div class="r-doc">
      <div class="r-doc-title">${esc(invoiceTitle)}</div>
      <div class="r-invoice"><span>${esc(rt('number'))}</span><b>${esc(invoiceNo)}</b></div>
      ${barcode ? `<div class="r-barcode-wrap">${barcode}<small dir="ltr">${esc(barcodeText)}</small></div>` : ''}
    </div>
    <div class="r-meta-grid">
      <div class="r-meta-row"><span>${esc(rt('date'))}</span><b><bdi dir="ltr">${esc(receiptDay(sale.iso))}</bdi></b></div>
      <div class="r-meta-row"><span>${esc(rt('time'))}</span><b><bdi dir="ltr">${esc(receiptClock(sale.iso))}</bdi></b></div>
      ${r.show_hijri && sale.hijri ? `<div class="r-meta-row r-span-2"><span>${esc(rt('hijri'))}</span><b>${esc(sale.hijri)}</b></div>` : ''}
      ${r.show_branch && branchName ? `<div class="r-meta-row r-span-2"><span>${esc(rt('branch'))}</span><b>${esc(branchName)}</b></div>` : ''}
    </div>
    ${(showCashier && cashierName) || (r.show_customer && customer) || sale.note ? `<div class="r-party">
      ${showCashier && cashierName ? `<div class="r-cashier r-cashier-${cashierPos}"><span>${esc(rt('cashier'))}:</span> ${esc(cashierName)}</div>` : ''}
      ${r.show_customer && customer ? `<div><span>${esc(rt('customer'))}:</span> ${esc(customer.name)}</div>` : ''}
      ${sale.note ? `<div><span>${esc(rt('notes'))}:</span> ${esc(sale.note)}</div>` : ''}
    </div>` : ''}
    <table class="r-items">
      <thead><tr><th>${esc(rt('product'))}</th><th class="r-qty">${esc(rt('qty'))}</th>
        <th class="r-unit">${esc(rt('unit_price'))}</th><th class="r-line">${esc(rt('line_total'))}</th><th class="r-cur"></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <table class="r-tot"><tbody>
      <tr><td>${esc(rt('receipt_items_total'))}</td><td class="r-amount">${money(sale.gross ?? sale.total ?? 0)}</td><td class="r-cur"></td></tr>
      ${sale.discount ? `<tr><td>${esc(rt('discount_l'))}</td><td class="r-amount">-${money(sale.discount)}</td><td class="r-cur"></td></tr>` : ''}
      ${showVat ? `<tr><td>${esc(rt('receipt_subtotal'))}</td><td class="r-amount">${money(net)}</td><td class="r-cur"></td></tr>` : ''}
      ${showVat ? `<tr><td>${esc(rt('receipt_vat'))}</td><td class="r-amount">${money(sale.vat)}</td><td class="r-cur"></td></tr>` : ''}
      <tr class="grand"><td>${esc(rt(showVat ? 'receipt_total' : 'total'))}</td><td class="r-amount">${money(sale.total)}</td><td class="r-cur">${riyal()}</td></tr>
    </tbody></table>
    ${r.show_payment ? `<div class="r-payment">
      <div><span>${esc(rt('payment'))}</span><b>${esc(payLabel)}</b></div>
      ${sale.payment !== 'credit' && sale.paid ? `<div><span>${esc(rt('paid'))}</span><b>${money(sale.paid)}</b></div>` : ''}
      ${sale.change_due ? `<div><span>${esc(rt('change'))}</span><b>${money(sale.change_due)}</b></div>` : ''}
    </div>` : ''}
    ${sale.payment === 'credit' ? `<div class="r-payment r-credit"><div><span>${esc(rt('credit'))}</span><b>${money(sale.total)}</b></div></div>` : ''}
    <div class="r-qr">${sale.qr ? qrSvg(sale.qr) : ''}</div>
    ${thankYou ? `<div class="r-note r-note-${thankYouPos}">${esc(thankYou)}</div>` : ''}
    ${sale.status === 'voided' ? `<div class="r-center r-title" style="color:#b3362b">✕ ${esc(rt('voided'))} ✕</div>` : ''}
  </div>`;
}
// Show A4 receipts at true 210 mm layout width, scaled down to fit the preview
// panel. The zoom is screen-only and is removed when the receipt is printed.
function fitA4Preview(root) {
  if (!root || typeof window === 'undefined' || !root.classList?.contains('wa4')) return;
  const host = root.parentElement;
  if (!host) return;
  const cs = getComputedStyle(host);
  const avail = host.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
  if (avail <= 0) return;
  const a4px = (210 * 96) / 25.4;
  root.classList.add('a4-preview-fit');
  root.style.setProperty('--a4-zoom', String(Math.min(1, avail / a4px)));
}
if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => {
    document.querySelectorAll('.receipt.wa4.a4-preview-fit').forEach((el) => fitA4Preview(el));
  });
}
function applyPrintPage(width, heightMm, settings = state.settings) {
  document.getElementById('print-page')?.remove();
  const style = document.createElement('style');
  style.id = 'print-page';
  const printable = receiptPageWidth(width);
  const m = receiptMargins(settings);
  // Height comes from measuring the receipt at the real print width (see
  // receiptPrintHeightMm), so the page matches the printed content exactly.
  const pageH = Math.max(60, Math.ceil(Number(heightMm) || 160));
  style.textContent = width === 'a4'
    ? `@page { size: A4; margin: ${12 + m.t}mm ${12 + m.r}mm ${12 + m.b}mm ${12 + m.l}mm; } @media print { html, body { margin: 0 !important; padding: 0 !important; } }`
    : `@page { size: ${printable}mm ${pageH}mm; margin: 0; } @media print { html, body { margin: 0 !important; padding: 0 !important; } #modal-root .receipt { width: ${printable}mm !important; max-width: ${printable}mm !important; margin: 0 auto !important; } }`;
  document.head.appendChild(style);
}
// Measure a receipt clone at the real print width (72mm on 80mm paper, 48mm on
// 58mm paper) with the same padding the print rules use. The screen receipt is
// wider, so measuring it directly gives a page that is too tall.
function receiptPrintHeightMm(el, settings = state.settings) {
  if (!el) return 160;
  const raw = settings.receipt?.width;
  if (raw === 'a4') return 0;
  const width = raw === '58' ? '58' : '80';
  const printable = receiptPageWidth(width);
  const m = receiptMargins(settings);
  const sidePad = width === '58' ? '1.5mm' : '2mm';
  const padTop = width === '58' ? '10px' : '14px';
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = `position:fixed;top:0;left:-10000px;visibility:hidden;pointer-events:none;width:${printable}mm;background:#fff`;
  const clone = el.cloneNode(true);
  clone.classList.remove('a4-preview-fit');
  clone.style.removeProperty('--a4-zoom');
  clone.style.width = `${printable}mm`;
  clone.style.maxWidth = `${printable}mm`;
  clone.style.margin = '0';
  clone.style.border = '0';
  clone.style.boxSizing = 'border-box';
  clone.style.padding = `calc(${padTop} + ${m.t}mm) calc(${sidePad} + ${m.r}mm) calc(6mm + ${m.b}mm) calc(${sidePad} + ${m.l}mm)`;
  host.appendChild(clone);
  document.body.appendChild(host);
  const px = Math.max(clone.offsetHeight || 0, clone.scrollHeight || 0, clone.getBoundingClientRect?.().height || 0);
  host.remove();
  if (!(px > 0)) return 160;
  return Math.max(60, Math.ceil((px * 25.4) / 96) + 2);
}
async function waitForReceiptAssets(root) {
  if (!root) return;
  const images = Array.from(root.querySelectorAll('img'));
  const imageReady = Promise.all(images.map((img) => {
    if (img.complete) return img.decode?.().catch(() => {}) || Promise.resolve();
    return new Promise((resolve) => {
      img.addEventListener('load', resolve, { once: true });
      img.addEventListener('error', resolve, { once: true });
    });
  }));
  await Promise.race([
    Promise.all([imageReady, document.fonts?.ready || Promise.resolve()]),
    new Promise((resolve) => setTimeout(resolve, 2500)),
  ]);
}
async function printReceiptDocument(settings, root) {
  await waitForReceiptAssets(root);
  if (settings.receipt?.width === 'a4') applyPrintPage('a4', 0, settings);
  else applyPrintPage(settings.receipt?.width === '58' ? '58' : '80', receiptPrintHeightMm(root, settings), settings);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  window.print();
}
let receiptCssCache = null;
async function standaloneReceiptHtml(settings, root) {
  if (!root) return '';
  if (!receiptCssCache) {
    const res = await fetch('/css/app.css');
    const css = await res.text();
    receiptCssCache = css
      .replace(/url\('\/fonts\//g, `url('${location.origin}/fonts/`)
      .replace(/url\("\/fonts\//g, `url("${location.origin}/fonts/`);
  }
  const raw = settings.receipt?.width;
  // Thermal printheads print about 72mm on an 80mm roll and 48mm on a 58mm roll.
  // Print on that narrower page so the driver keeps the whole receipt inside the
  // printable area; a page as wide as the paper gets cut off on the right side.
  // The receipt keeps its 14px 17px padding and the 6mm bottom padding that keeps
  // the thank-you line above the printer's unprintable bottom edge.
  const width = receiptPageWidth(raw);
  // Use nearly the full printable width: 2mm side padding on 80mm, 1.5mm on
  // 58mm. The old 17px padding inside the 72mm page left only 63mm of content.
  const sidePad = raw === '58' ? '1.5mm' : '2mm';
  const padTop = raw === '58' ? '10px' : '14px';
  const thermalPad = `padding:calc(${padTop} + var(--rm-t, 0mm)) calc(${sidePad} + var(--rm-r, 0mm)) calc(6mm + var(--rm-b, 0mm)) calc(${sidePad} + var(--rm-l, 0mm))!important;overflow-wrap:anywhere`;
  const m = receiptMargins(settings);
  // A4 uses real page margins so page 2 and later keep their top and bottom space.
  const pageCss = width === 210
    ? `@page{size:A4;margin:${12 + m.t}mm ${12 + m.r}mm ${12 + m.b}mm ${12 + m.l}mm}`
    : `@page{size:${width}mm auto;margin:0}`;
  // #modal-root raises the specificity above the app's .receipt.w80 print rule.
  const receiptSel = '#modal-root .receipt';
  const bodyCss = width === 210
    ? `html,body{margin:0;padding:0;background:#fff}body{box-sizing:border-box}${receiptSel}{width:100%!important;max-width:100%!important;min-height:0!important;margin:0!important;padding:0!important;border:0!important;box-shadow:none!important;box-sizing:border-box!important}`
    : `html,body{width:${width}mm;margin:0;padding:0;background:#fff}body{box-sizing:border-box}${receiptSel}{width:${width}mm!important;max-width:${width}mm!important;margin:0 auto!important;${thermalPad};border:0!important;box-shadow:none!important;box-sizing:border-box!important}`;
  // The app print CSS hides every body child except #modal-root, so keep the
  // standalone receipt inside that wrapper and force it visible for printing.
  const fixCss = `@media print{html,body{margin:0!important;padding:0!important;height:auto!important;overflow:visible!important}body>*{display:block!important}${receiptSel}{${width === 210
    ? 'width:100%!important;max-width:100%!important;min-height:0!important;margin:0!important;padding:0!important;border:0!important;box-shadow:none!important'
    : `width:${width}mm!important;max-width:${width}mm!important;margin:0 auto!important;${thermalPad};border:0!important;box-shadow:none!important`}}}`;
  const clone = root.cloneNode(true);
  clone.classList.remove('a4-preview-fit');
  clone.style.removeProperty('--a4-zoom');
  const dir = clone.getAttribute('dir') || document.documentElement.getAttribute('dir') || (state.lang === 'ar' || state.lang === 'ur' ? 'rtl' : 'ltr');
  // Copy the old-WebView flag into the standalone print page so the receipt
  // gap fallbacks in app.css still apply there.
  const gapClass = document.documentElement.classList.contains('no-flex-gap') ? ' class="no-flex-gap"' : '';
  return `<!doctype html><html dir="${dir}"${gapClass}><head><meta charset="utf-8"><style>${receiptCssCache}\n${pageCss}\n${bodyCss}\n${fixCss}</style></head><body><div id="modal-root">${clone.outerHTML}</div></body></html>`;
}

// Print page width in mm: A4, or the printable width of a thermal roll
// (48mm on a 58mm roll, 72mm on an 80mm roll).
function receiptPageWidth(raw) {
  return raw === 'a4' ? 210 : raw === '58' ? 48 : 72;
}
function printFailureText() {
  return state.lang === 'ar' ? 'تعذرت الطباعة. راجع الطابعة في الإعدادات.' : 'The print did not start. Check the printer in Settings.';
}
// Turn printer routing errors from the desktop app into the app language.
function printerJobError(res) {
  const byCode = {
    choose_label_printer: setupText('اختر طابعة الملصقات من قائمة طابعة الملصقات في مصمم الملصقات.', 'Choose your label printer in the Label printer list in the Label designer.'),
    no_label_printer: setupText('لم يتم اكتشاف طابعة ملصقات. اختر طابعتك من قائمة طابعة الملصقات في مصمم الملصقات.', 'No label printer was detected. Choose your printer in the Label printer list in the Label designer.'),
    label_printer_offline: setupText('طابعة الملصقات غير جاهزة. شغّلها أو اختر طابعة أخرى من مصمم الملصقات.', 'The label printer is not ready. Turn it on or choose another printer in the Label designer.'),
  };
  return byCode[res?.code] || res?.error || printFailureText();
}
// Print a receipt without opening the preview window. Used after a sale and for
// the reprint shortcut when the preview setting is off (background printing).
async function printReceiptOffscreen(sale, items, { duplicate = false } = {}) {
  const settings = state.settings;
  const desktop = !!(printing && printing.isDesktop && printing.isDesktop() && window.snsDesktop?.printHtml);
  let net = { fallback: true };
  try {
    if (printing) net = await printing.printSaleReceipt(sale, items, { duplicate: !!duplicate });
  } catch { net = { fallback: true }; }
  if (!net.fallback) {
    if (net.ok) { toast(net.duplicate ? net.message : (state.lang === 'ar' ? 'تمت الطباعة' : 'Printed')); return true; }
    if (!desktop) { toast(net.error || printFailureText(), true); return false; }
  }
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;top:0;left:-10000px;visibility:hidden;pointer-events:none';
  document.body.appendChild(host);
  try {
    host.innerHTML = receiptHtml(sale, items, settings);
    const root = host.querySelector('.receipt');
    if (!root) throw new Error(state.lang === 'ar' ? 'لا يوجد إيصال للطباعة.' : 'There is no receipt to print.');
    await waitForReceiptAssets(root);
    const html = await standaloneReceiptHtml(settings, root);
    if (!html) throw new Error(state.lang === 'ar' ? 'لا يوجد إيصال للطباعة.' : 'There is no receipt to print.');
    if (desktop) {
      const widthMm = receiptPageWidth(settings.receipt?.width);
      const heightMm = settings.receipt?.width === 'a4' ? 0 : receiptPrintHeightMm(root, settings);
      const res = await printing.printWithWindowsPrinter(html, { deviceName: printing.getWindowsPrinter(), widthMm, heightMm, jobKind: 'receipt' });
      if (res && res.ok) toast(state.lang === 'ar' ? 'تمت الطباعة' : 'Printed');
      else toast(printerJobError(res), true);
      return !!(res && res.ok);
    }
    // Browser build: print from a hidden frame so no preview covers the sell screen.
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    doc.open(); doc.write(html); doc.close();
    await Promise.race([new Promise((resolve) => setTimeout(resolve, 350)), (doc.fonts?.ready || Promise.resolve()).catch(() => {})]);
    try { fitAutoPageHeight(doc); } catch { /* ignore */ }
    try { frame.contentWindow.focus(); frame.contentWindow.print(); }
    catch { frame.remove(); throw new Error(printFailureText()); }
    setTimeout(() => frame.remove(), 30000);
    return true;
  } catch (e) {
    toast(e?.message || printFailureText(), true);
    return false;
  } finally {
    host.remove();
  }
}

function showReceipt(sale, items, autoPrint = false, settings = state.settings, printOpts = {}) {
  $modal.innerHTML = `
  <div class="modal-back"><div class="modal ${settings.receipt?.width === 'a4' ? 'modal-wide' : ''}">
    <div class="row no-print" style="margin-bottom:10px">
      <h2 class="grow">${t('number')} ${esc(sale.number)}</h2>
      ${sale.status === 'completed' && !(Number(sale.refunded) > 0) ? `<button class="btn danger sm" id="void-btn">${t('void')}</button>` : ''}
      <button class="btn line sm" id="copy-btn">${state.lang === 'ar' ? 'نسخة مكررة' : 'Duplicate'}</button>
      <button class="btn brass" id="print-btn">${t('print')}</button>
      <button class="btn line" id="close-btn">${t('close')}</button>
    </div>
    ${receiptHtml(sale, items, settings)}
  </div></div>`;
  const receiptRoot = $modal.querySelector('.receipt');
  fitA4Preview(receiptRoot);
  const syncPrintPage = () => applyPrintPage(settings.receipt?.width, receiptPrintHeightMm(receiptRoot, settings), settings);
  syncPrintPage();
  if (settings.receipt?.width !== 'a4' && receiptRoot) {
    requestAnimationFrame(syncPrintPage);
    waitForReceiptAssets(receiptRoot).then(syncPrintPage);
  }
  let busy = false;
  const browserPrint = async () => {
    if (printing && printing.isDesktop && printing.isDesktop() && window.snsDesktop?.printHtml) {
      try {
        const root = $modal.querySelector('.receipt');
        const html = await standaloneReceiptHtml(settings, root);
        if (!html) throw new Error(state.lang === 'ar' ? 'لا يوجد إيصال للطباعة.' : 'There is no receipt to print.');
        const widthMm = receiptPageWidth(settings.receipt?.width);
        const heightMm = settings.receipt?.width === 'a4' ? 0 : receiptPrintHeightMm(root, settings);
        const res = await printing.printWithWindowsPrinter(html, { deviceName: printing.getWindowsPrinter(), widthMm, heightMm, jobKind: 'receipt' });
        if (res && res.ok) {
          toast(state.lang === 'ar' ? 'تمت الطباعة' : 'Printed');
          $modal.innerHTML = ''; state.focusScan = state.view === 'pos';
        } else {
          toast(printerJobError(res), true);
        }
      } catch (e) {
        toast(e?.message || (state.lang === 'ar' ? 'تعذرت الطباعة. راجع الطابعة في الإعدادات.' : 'The print did not start. Check the printer in Settings.'), true);
      }
      return;
    }
    const done = () => { $modal.innerHTML = ''; state.focusScan = state.view === 'pos'; };
    window.addEventListener('afterprint', done, { once: true });
    await printReceiptDocument(settings, $modal.querySelector('.receipt'));
  };
  const printAndClose = async (opts = {}) => {
    if (busy) return;
    busy = true;
    try {
      // Network printer configured for the branch: send through the printing service.
      // Without one, keep the existing browser print flow unchanged.
      // A designer test print uses sample data, so it must never reach a branch network printer.
      const net = (!printOpts.noNetwork && printing) ? await printing.printSaleReceipt(sale, items, { duplicate: !!opts.duplicate }) : { fallback: true };
      if (net.fallback) { await browserPrint(); return; }
      if (net.ok) {
        toast(net.duplicate ? net.message : (state.lang === 'ar' ? 'تمت الطباعة' : 'Printed'));
        $modal.innerHTML = ''; state.focusScan = state.view === 'pos';
        return;
      }
      // A network printer that did not answer must not block the Windows printer.
      if (printing && printing.isDesktop && printing.isDesktop() && window.snsDesktop?.printHtml) await browserPrint();
    } finally { busy = false; }
  };
  document.getElementById('print-btn').addEventListener('click', () => printAndClose());
  document.getElementById('copy-btn')?.addEventListener('click', () => printAndClose({ duplicate: true }));
  document.getElementById('close-btn').addEventListener('click', () => { $modal.innerHTML = ''; });
  document.getElementById('void-btn')?.addEventListener('click', async () => {
    if (!confirm(t('confirm_void'))) return;
    try {
      const res = await api('POST', `/api/sales/${sale.id}/void`);
      $modal.innerHTML = '';
      state.dashboard = null; state.report = null;
      await loadData().catch(() => {});
      await loadSales().catch(() => {});
      showReceipt(res.sale, items);
    } catch (e) { alert(e.message); }
  });
  if (autoPrint) setTimeout(() => { printAndClose(); }, 350);
}

// ---------- inventory ----------
function viewInventory() {
  const q = state.invQuery.trim().toLowerCase();
  const matches = (p) => {
    if (state.invCategory && !posCatMatch(p.category, state.invCategory)) return false;
    if (!q) return true;
    const text = state.invBy === 'barcode'
      ? String(p.barcode || '')
      : state.invBy === 'name'
        ? `${p.name_ar || ''} ${p.name_en || ''}`
        : `${p.barcode || ''} ${p.name_ar || ''} ${p.name_en || ''} ${p.category || ''}`;
    return text.toLowerCase().includes(q);
  };
  const visible = state.products.filter(matches).sort((a, b) => {
    if (state.invSort === 'stock') return (b.stock || 0) - (a.stock || 0);
    if (state.invSort === 'category') return String(a.category || '').localeCompare(String(b.category || ''), 'ar');
    if (state.invSort === 'expiry') return String(a.expiry || '9999').localeCompare(String(b.expiry || '9999'));
    return String(state.lang === 'ar' ? a.name_ar : a.name_en || a.name_ar).localeCompare(String(state.lang === 'ar' ? b.name_ar : b.name_en || b.name_ar), 'ar');
  });
  const categories = [...new Set(state.products.map((p) => p.category).filter(Boolean))];
  const totalStock = visible.reduce((sum, p) => sum + (Number(p.stock) || 0), 0);
  const retailValue = visible.reduce((sum, p) => sum + (Number(p.price) || 0) * (Number(p.stock) || 0), 0);
  const costValue = visible.reduce((sum, p) => sum + (Number(p.cost) || 0) * (Number(p.stock) || 0), 0);
  const lowCount = visible.filter((p) => p.stock <= p.low_stock).length;
  const catOptions = [`<option value="">${t('all')}</option>`]
    .concat(categories.map((c) => `<option value="${esc(c)}" ${state.invCategory === c ? 'selected' : ''}>${esc(c)}</option>`)).join('');
  const byOptions = [['all', t('search_all')], ['barcode', t('search_barcode')], ['name', t('search_name')]]
    .map(([v, label]) => `<option value="${v}" ${state.invBy === v ? 'selected' : ''}>${label}</option>`).join('');
  const sortOptions = [['name', t('sort_name')], ['category', t('sort_category')], ['stock', t('sort_stock')], ['expiry', t('sort_expiry')]]
    .map(([v, label]) => `<option value="${v}" ${state.invSort === v ? 'selected' : ''}>${label}</option>`).join('');
  const invCards = visible.map((p) => {
    const expired = p.expiry && p.expiry < todayStr();
    return `
    <article class="stock-card">
      <div class="stock-card-head">
        <div class="grow">
          <b>${esc(p.name_ar || p.name_en)}</b>
          ${p.name_ar && p.name_en ? `<div class="muted stock-card-en">${esc(p.name_en)}</div>` : ''}
          <div class="muted stock-card-code" dir="ltr">${esc(p.barcode || '-')}</div>
        </div>
        <span class="badge${p.stock <= 0 ? ' out' : p.stock <= p.low_stock ? ' low' : ''}">${p.stock}</span>
      </div>
      <div class="stock-card-prices">
        <span>${t('price')} <b>${money(p.price || 0)}</b></span>
        <span>${t('cost')} <b>${money(p.cost || 0)}</b></span>
        ${p.category ? `<span class="inv-tag">${esc(p.category)}</span>` : ''}
        ${p.expiry ? `<span class="inv-tag${expired ? ' inv-exp' : ''}">${esc(p.expiry)}</span>` : ''}
        ${p.stop_sale ? `<span class="pill no">${t('stop_sale_on')}</span>` : ''}
        ${p.active ? '' : `<span class="pill no">${t('archived')}</span>`}
      </div>
      <div class="stock-card-actions">
        <button class="btn sm line" data-stock="${p.id}:-1">−1</button>
        <button class="btn sm line" data-stock="${p.id}:1">+1</button>
        <button class="btn sm line" data-card="${p.id}">${t('product_card')}</button>
        <button class="btn sm" data-edit="${p.id}">${t('edit')}</button>
        <button class="btn sm danger" data-del="${p.id}">${t('del')}</button>
      </div>
    </article>`;
  }).join('');
  const rows = visible.map((p) => {
    const expired = p.expiry && p.expiry < todayStr();
    const meta = [
      p.category ? `<span class="inv-tag">${esc(p.category)}</span>` : '',
      p.unit ? `<span class="inv-tag">${esc(p.unit)}</span>` : '',
      p.expiry ? `<span class="inv-tag${expired ? ' inv-exp' : ''}">${esc(p.expiry)}</span>` : '',
      p.stop_sale ? `<span class="pill no">${t('stop_sale_on')}</span>` : '',
    ].filter(Boolean).join('');
    return `
    <tr>
      <td><span dir="ltr">${esc(p.barcode || '-')}</span></td>
      <td class="inv-name"><b>${esc(p.name_ar || p.name_en)}</b>${p.name_ar && p.name_en ? `<br><small class="muted">${esc(p.name_en)}</small>` : ''}${meta ? `<div class="inv-meta">${meta}</div>` : ''}</td>
      <td>${money(p.cost || 0)}</td>
      <td>${money(p.price || 0)}</td>
      <td class="inv-stock"><span class="badge${p.stock <= 0 ? ' out' : p.stock <= p.low_stock ? ' low' : ''}">${p.stock}</span>
        <div class="inv-step">
          <button class="btn sm line" data-stock="${p.id}:-1">−1</button>
          <button class="btn sm line" data-stock="${p.id}:1">+1</button>
        </div></td>
      <td>${p.active ? `<span class="pill">${t('active')}</span>` : `<span class="pill no">${t('archived')}</span>`}</td>
      <td><div class="row inv-actions">
        <button class="btn sm line" data-card="${p.id}">${t('product_card')}</button>
        <button class="btn sm" data-edit="${p.id}">${t('edit')}</button>
        <button class="btn sm danger" data-del="${p.id}">${t('del')}</button>
      </div></td>
    </tr>`;
  }).join('');
  return `
  <div class="stats">
    <div class="stat"><div class="v">${visible.length}</div><div class="k">${t('total_products')}</div></div>
    <div class="stat"><div class="v">${totalStock}</div><div class="k">${t('total_stock')}</div></div>
    <div class="stat"><div class="v">${money(retailValue)}</div><div class="k">${t('retail_value')}</div></div>
    <div class="stat"><div class="v">${money(costValue)}</div><div class="k">${t('cost_value')}</div></div>
    <div class="stat"><div class="v">${lowCount}</div><div class="k">${t('low_stock_count')}</div></div>
  </div>
  <div class="card">
    <div class="row" style="margin-bottom:12px"><h2 class="grow">${t('inventory')} <span class="muted">${visible.length} / ${state.products.length}</span></h2>
      <button class="btn brass" id="add-product">${t('add_product')}</button></div>
    <div class="row inv-filters" style="margin-bottom:10px">
      <label class="field grow" style="margin:0"><span>${t('search')}</span><input id="inv-search" value="${esc(state.invQuery)}" placeholder="${t('search')}"></label>
      <label class="field" style="margin:0;min-width:130px"><span>${t('search_by')}</span><select id="inv-by">${byOptions}</select></label>
      <label class="field" style="margin:0;min-width:130px"><span>${t('category')}</span><select id="inv-cat">${catOptions}</select></label>
      <label class="field" style="margin:0;min-width:130px"><span>${t('sort')}</span><select id="inv-sort">${sortOptions}</select></label>
      <button class="btn line" id="inv-clear" style="margin-top:18px">${t('clear_filters')}</button>
    </div>
    <div class="row" style="margin-bottom:12px">
      <button class="btn line" id="export-products">${t('export_csv')}</button>
      <button class="btn line" id="import-products">${t('import_csv')}</button>
      <input type="file" id="import-file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain" hidden>
      <button class="btn line" id="price-list">${t('price_list')}</button>
      <button class="btn line" id="label-designer">${state.lang === 'ar' ? 'ملصقات الباركود' : 'Barcode labels'}</button>
      <button class="btn line" id="print-inventory">${t('print_inventory')}</button>
    </div>
    ${!state.products.length ? `<div class="err" style="background:#f7f1df;color:var(--forest-800);border-color:var(--brass-300)"><div class="row"><span class="grow">${t('sample_hint')}</span><button class="btn sm brass" id="load-samples">${t('sample_catalog')}</button></div></div>` : ''}
    <div class="stock-cards">${invCards || `<p class="muted">${t('no_results')}</p>`}</div>
    <div class="prod-table-wrap"><table class="list">
      <thead><tr><th>${t('barcode')}</th><th>${t('product')}</th><th>${t('cost')}</th><th>${t('price')}</th><th>${t('stock')}</th><th>${t('status')}</th><th></th></tr></thead>
      <tbody>${rows || `<tr><td colspan="7" class="muted">${t('no_results')}</td></tr>`}</tbody></table></div>
  </div>`;
}
function wireInventory() {
  document.getElementById('add-product')?.addEventListener('click', () => productForm(null));
  const search = document.getElementById('inv-search');
  if (search) search.addEventListener('input', () => { state.invQuery = search.value; refreshInventory(); });
  document.getElementById('inv-by')?.addEventListener('change', (e) => { state.invBy = e.target.value; render(); });
  document.getElementById('inv-cat')?.addEventListener('change', (e) => { state.invCategory = e.target.value; render(); });
  document.getElementById('inv-sort')?.addEventListener('change', (e) => { state.invSort = e.target.value; render(); });
  document.getElementById('inv-clear')?.addEventListener('click', () => {
    state.invQuery = ''; state.invBy = 'all'; state.invCategory = ''; state.invSort = 'name'; render();
  });
  document.getElementById('export-products')?.addEventListener('click', exportProductsCsv);
  document.getElementById('import-products')?.addEventListener('click', () => document.getElementById('import-file')?.click());
  document.getElementById('import-file')?.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (file) await importProductsCsv(file);
    event.target.value = '';
  });
  document.getElementById('price-list')?.addEventListener('click', showPriceList);
  document.getElementById('label-designer')?.addEventListener('click', () => openLabelDesigner({ state, esc, openModal, closeModal, toast, money }));
  document.getElementById('print-inventory')?.addEventListener('click', showInventoryPrint);
  document.getElementById('load-samples')?.addEventListener('click', loadSampleProducts);
  $app.querySelectorAll('[data-card]').forEach((b) => b.addEventListener('click', () =>
    productCard(state.products.find((p) => p.id === Number(b.dataset.card)))));
  $app.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () =>
    productForm(state.products.find((p) => p.id === Number(b.dataset.edit)))));
  $app.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(t('confirm_delete'))) return;
    try { await api('DELETE', `/api/products/${b.dataset.del}`); await loadData(); render(); }
    catch (e) { alert(e.message); }
  }));
  $app.querySelectorAll('[data-stock]').forEach((b) => b.addEventListener('click', async () => {
    const [id, delta] = b.dataset.stock.split(':').map(Number);
    try { await api('POST', `/api/products/${id}/stock`, { delta, branch_id: state.branchId }); await loadData(); render(); }
    catch (e) { alert(e.message); }
  }));
  $app.querySelectorAll('[data-set]').forEach((b) => b.addEventListener('click', async () => {
    const value = prompt(t('set_stock'));
    if (value === null) return;
    const p = state.products.find((x) => x.id === Number(b.dataset.set));
    const delta = Number(value) - p.stock;
    try { await api('POST', `/api/products/${b.dataset.set}/stock`, { delta, branch_id: state.branchId }); await loadData(); render(); }
    catch (e) { alert(e.message); }
  }));
}
function refreshInventory() {
  render();
  const input = document.getElementById('inv-search');
  if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
}

function productCard(product) {
  if (!product) return;
  const p = product;
  const margin = p.price ? Math.round(((p.price - (p.cost || 0)) / p.price) * 100) : 0;
  $modal.innerHTML = `
  <div class="modal-back"><div class="modal" style="max-width:620px">
    <div class="row" style="margin-bottom:12px"><h2 class="grow">${t('product_card')}</h2>
      ${can('inventory.adjust') ? `<button class="btn line" id="pc-adjust">${t('stock')}</button>` : ''}
      <button class="btn" id="pc-edit">${t('edit')}</button>
      <button class="btn line" id="pc-close">${t('close')}</button></div>
    <div class="card" style="margin:0">
      <h2>${esc(p.name_ar)} <span class="muted">${esc(p.name_en)}</span></h2>
      <div class="stats" style="margin-bottom:12px">
        <div class="stat"><div class="v">${money(p.price || 0)}</div><div class="k">${t('price')}</div></div>
        <div class="stat"><div class="v">${money(p.cost || 0)}</div><div class="k">${t('cost')}</div></div>
        <div class="stat"><div class="v">${margin}%</div><div class="k">${t('margin')}</div></div>
        <div class="stat"><div class="v">${p.stock}</div><div class="k">${t('stock')}</div></div>
      </div>
      <table class="list"><tbody>
        <tr><th>${t('barcode')}</th><td dir="ltr">${esc(p.barcode || '-')}</td></tr>
        <tr><th>${t('category')}</th><td>${esc(p.category || '-')}</td></tr>
        <tr><th>${t('unit')}</th><td>${esc(p.unit || '-')}</td></tr>
        <tr><th>${t('low_stock')}</th><td>${p.low_stock}</td></tr>
        <tr><th>${t('expiry')}</th><td>${esc(p.expiry || t('no_expiry'))}</td></tr>
        <tr><th>${t('stop_sale')}</th><td>${p.stop_sale ? t('stop_sale_on') : '-'}</td></tr>
        <tr><th>${t('discount_pct')}</th><td>${Number(p.discount) || 0}%</td></tr>
        <tr><th>${t('tax_pct')}</th><td>${Number(p.tax) || 0}%</td></tr>
        <tr><th>${t('notes')}</th><td>${esc(p.note || '-')}</td></tr>
        <tr><th>${t('status')}</th><td>${p.active ? t('active') : t('archived')}</td></tr>
      </tbody></table>
    </div>
  </div></div>`;
  document.getElementById('pc-close').addEventListener('click', () => { $modal.innerHTML = ''; });
  document.getElementById('pc-edit').addEventListener('click', () => { $modal.innerHTML = ''; productForm(p); });
  document.getElementById('pc-adjust')?.addEventListener('click', () => { $modal.innerHTML = ''; stockAdjustForm(p); });
}

function stockAdjustForm(product) {
  openModal(`
    <h2>${t('stock')} · ${esc(product.name_ar)}</h2>
    <div class="err" id="sa-err" hidden></div>
    <div class="stat" style="margin-bottom:10px"><div class="k">${t('stock')}</div><div class="v">${product.stock}</div></div>
    <div class="row">
      <label class="field grow"><span class="req">${t('qty')}</span><input id="sa-delta" type="number" step="1" placeholder="+10 / -2"></label>
      <label class="field grow"><span>${t('reason')}</span><select id="sa-reason">
        <option value="adjust">${t('inventory')}</option><option value="damaged">${t('refund')} / ${t('del')}</option>
        <option value="count">${t('counted')}</option></select></label>
    </div>
    <label class="row"><input type="checkbox" id="sa-absolute"> <span>${t('counted')}</span></label>
    <label class="field"><span>${t('notes')}</span><input id="sa-note"></label>
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="sa-save">${t('save')}</button>
      <button class="btn line" id="sa-cancel">${t('cancel')}</button>
    </div>`);
  document.getElementById('sa-cancel').addEventListener('click', closeModal);
  document.getElementById('sa-save').addEventListener('click', async () => {
    try {
      await api('POST', `/api/products/${product.id}/stock`, {
        delta: Number(document.getElementById('sa-delta').value) || 0,
        absolute: document.getElementById('sa-absolute').checked,
        reason: document.getElementById('sa-reason').value,
        note: document.getElementById('sa-note').value.trim(),
        branch_id: state.branchId,
      });
      state.loaded.moves = false;
      closeModal(); await loadData(); render(); toast(t('save'));
    } catch (e) { modalError('sa-err', e); }
  });
}

function showPrintTable(title, headers, rows) {
  const head = headers.map((h) => `<th>${esc(h)}</th>`).join('');
  const body = rows.map((row) => `<tr>${row.map((cell, i) => `<td data-l="${esc(headers[i] || '')}">${cell}</td>`).join('')}</tr>`).join('');
  $modal.innerHTML = `
  <div class="modal-back"><div class="modal">
    <div class="row no-print" style="margin-bottom:12px"><h2 class="grow">${esc(title)}</h2>
      <button class="btn brass" id="pt-print">${t('print')}</button>
      <button class="btn line" id="pt-close">${t('close')}</button></div>
    <div class="card" style="margin:0"><h2 class="no-print">${esc(title)}</h2>
      <div style="overflow:auto"><table class="list"><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${headers.length}" class="muted">-</td></tr>`}</tbody></table></div>
    </div>
  </div></div>`;
  document.getElementById('pt-close').addEventListener('click', () => { $modal.innerHTML = ''; });
  document.getElementById('pt-print').addEventListener('click', () => {
    const html = `<!doctype html><html dir="${state.lang === 'ar' || state.lang === 'ur' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>${esc(title)}</title>
      <style>@page{size:A4;margin:12mm}body{font-family:'IBM Plex Sans Arabic',system-ui,sans-serif;color:#111;font-size:12px}
      h1{font-size:17px;margin:0 0 8px}table{width:100%;border-collapse:collapse;margin-top:8px}
      th,td{border-bottom:1px solid #ccc;padding:5px 6px;text-align:start}th{background:#f4f1ea}</style></head><body>
      <h1>${esc(title)}</h1>
      <table><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${headers.length}">-</td></tr>`}</tbody></table>
      </body></html>`;
    openPaperPrint(html, true);
  });
}

function showPriceList() {
  const products = state.products.filter((p) => p.active);
  showPrintTable(t('price_list'), [t('barcode'), t('name_ar'), t('unit'), t('price')],
    products.map((p) => [esc(p.barcode || '-'), esc(state.lang === 'ar' ? p.name_ar : p.name_en || p.name_ar), esc(p.unit || '-'), money(p.price || 0)]));
}

function showInventoryPrint() {
  const products = state.products.filter((p) => p.active);
  showPrintTable(t('inventory'), [t('barcode'), t('name_ar'), t('category'), t('unit'), t('cost'), t('price'), t('stock'), t('expiry')],
    products.map((p) => [esc(p.barcode || '-'), esc(state.lang === 'ar' ? p.name_ar : p.name_en || p.name_ar), esc(p.category || '-'), esc(p.unit || '-'), money(p.cost || 0), money(p.price || 0), String(p.stock), esc(p.expiry || '-')]));
}

async function loadSampleProducts() {
  try {
    const products = [
      { barcode: '6281007000011', name_ar: 'قهوة عربية 250 جم', name_en: 'Arabic Coffee 250g', category: 'قهوة', unit: '250 جم', price: 1995, cost: 1450, stock: 42, low_stock: 8, expiry: '2027-05-01', note: 'منتج أساسي', discount: 0, tax: 15, active: true },
      { barcode: '6281007000028', name_ar: 'حليب كامل الدسم 1 لتر', name_en: 'Full Cream Milk 1L', category: 'ألبان', unit: '1 لتر', price: 550, cost: 420, stock: 120, low_stock: 20, expiry: '2026-12-28', note: 'يباع بسرعة', discount: 0, tax: 15, active: true },
      { barcode: '6281007000035', name_ar: 'بيض بلدي 30 حبة', name_en: 'Farm Eggs 30pcs', category: 'بيض', unit: '30 حبة', price: 1895, cost: 1550, stock: 36, low_stock: 10, expiry: '2027-01-15', note: '', discount: 0, tax: 15, active: true },
      { barcode: '6281007000042', name_ar: 'أرز بسمتي 5 كجم', name_en: 'Basmati Rice 5kg', category: 'مواد غذائية', unit: '5 كجم', price: 3995, cost: 3250, stock: 18, low_stock: 6, expiry: '2027-08-20', note: 'عرض الجملة', discount: 5, tax: 15, active: true },
      { barcode: '6281007000059', name_ar: 'زيت دوار الشمس 1.5 لتر', name_en: 'Sunflower Oil 1.5L', category: 'زيوت', unit: '1.5 لتر', price: 2295, cost: 1870, stock: 54, low_stock: 12, expiry: '2027-03-10', note: '', discount: 0, tax: 15, active: true },
      { barcode: '6281007000066', name_ar: 'ماء معدني 600 مل', name_en: 'Mineral Water 600ml', category: 'مشروبات', unit: '600 مل', price: 150, cost: 80, stock: 240, low_stock: 40, expiry: '2027-06-01', note: '', discount: 0, tax: 15, active: true },
      { barcode: '6281007000073', name_ar: 'شاي أخضر 100 كيس', name_en: 'Green Tea 100 bags', category: 'مشروبات', unit: '100 كيس', price: 1595, cost: 1120, stock: 27, low_stock: 8, expiry: '2027-09-12', note: '', discount: 0, tax: 15, active: true },
      { barcode: '6281007000080', name_ar: 'تمر سكري 500 جم', name_en: 'Sukari Dates 500g', category: 'تمور', unit: '500 جم', price: 2495, cost: 1900, stock: 22, low_stock: 6, expiry: '2027-02-18', note: 'منتج محلي', discount: 0, tax: 15, active: true },
      { barcode: '6281007000097', name_ar: 'دقيق فاخر 2 كجم', name_en: 'Premium Flour 2kg', category: 'مواد غذائية', unit: '2 كجم', price: 1250, cost: 920, stock: 63, low_stock: 15, expiry: '2027-04-05', note: '', discount: 0, tax: 15, active: true },
      { barcode: '6281007000103', name_ar: 'عصير برتقال 1 لتر', name_en: 'Orange Juice 1L', category: 'مشروبات', unit: '1 لتر', price: 895, cost: 610, stock: 48, low_stock: 10, expiry: '2026-12-24', note: 'قريب الانتهاء', discount: 10, tax: 15, active: true },
      { barcode: '6281007000110', name_ar: 'جبن شيدر 200 جم', name_en: 'Cheddar Cheese 200g', category: 'ألبان', unit: '200 جم', price: 1395, cost: 1050, stock: 31, low_stock: 8, expiry: '2027-01-30', note: '', discount: 0, tax: 15, active: true },
      { barcode: '6281007000127', name_ar: 'مناديل ورقية 6 علب', name_en: 'Tissue Boxes 6pcs', category: 'منظفات', unit: '6 علب', price: 1795, cost: 1320, stock: 44, low_stock: 10, expiry: '', note: '', discount: 0, tax: 15, active: true },
      { barcode: '6281007000134', name_ar: 'صابون غسيل 3 لتر', name_en: 'Laundry Detergent 3L', category: 'منظفات', unit: '3 لتر', price: 2195, cost: 1650, stock: 19, low_stock: 6, expiry: '', note: 'عرض عائلي', discount: 0, tax: 15, active: true },
      { barcode: '6281007000141', name_ar: 'بطاطس مقلية 1 كجم', name_en: 'Frozen Fries 1kg', category: 'مجمدة', unit: '1 كجم', price: 1495, cost: 1080, stock: 0, low_stock: 8, expiry: '2027-07-19', note: 'نفذت الكمية', discount: 0, tax: 15, active: true },
      { barcode: '6281007000158', name_ar: 'شوكولاتة داكنة 100 جم', name_en: 'Dark Chocolate 100g', category: 'حلويات', unit: '100 جم', price: 1195, cost: 780, stock: 12, low_stock: 4, expiry: '2027-03-22', note: 'إيقاف مؤقت', discount: 0, tax: 15, stop_sale: true, active: true },
    ];
    const res = await api('POST', '/api/products/import', { products });
    alert(`${t('sample_catalog')} ✓  +${res.inserted}`);
    await loadData();
    render();
  } catch (e) { alert(e.message || String(e)); }
}

function exportProductsCsv() {
  const headers = ['barcode', 'name_ar', 'name_en', 'category', 'unit', 'price', 'cost', 'stock', 'low_stock', 'expiry', 'stop_sale', 'note', 'discount', 'tax', 'active'];
  const cell = (value) => {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const rows = state.products.map((p) => [
    p.barcode || '', p.name_ar || '', p.name_en || '', p.category || '', p.unit || '',
    money(p.price), money(p.cost || 0), p.stock, p.low_stock, p.expiry || '',
    p.stop_sale ? 1 : 0, p.note || '', p.discount || 0, p.tax ?? 15, p.active ? 1 : 0,
  ]);
  const csv = '\uFEFF' + [headers, ...rows].map((row) => row.map(cell).join(',')).join('\r\n');
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `sns-products-${todayStr()}.csv`);
}

async function importProductsCsv(file) {
  try {
    const parsed = parseProductRows(await file.text(), { vatIncluded: state.settings.store?.vat_included !== false });
    if (!parsed.products.length) throw new Error(t('import_hint'));
    const ar = state.lang === 'ar';
    // Existing products keep their stock by default. Replacing stock needs a clear yes.
    const replaceStock = confirm(ar
      ? 'سيتم تحديث بيانات المنتجات (الاسم والسعر وغيرها). المخزون الحالي محفوظ تلقائياً.\n\nاضغط «موافق» لاستبدال المخزون الحالي بأرقام الملف (غير مستحسن).\nاضغط «إلغاء» للحفاظ على المخزون الحالي.'
      : 'Product details (name, price and more) will be updated. Current stock is kept automatically.\n\nPress OK to replace current stock with the numbers in the file (not recommended).\nPress Cancel to keep current stock.');
    const CHUNK = 1500;
    let inserted = 0, updated = 0, stockKept = 0, stockReplaced = 0;
    for (let i = 0; i < parsed.products.length; i += CHUNK) {
      const res = await api('POST', '/api/products/import', { products: parsed.products.slice(i, i + CHUNK), branch_id: state.branchId, replace_stock: replaceStock });
      inserted += res.inserted || 0; updated += res.updated || 0;
      stockKept += res.stock_kept || 0; stockReplaced += res.stock_replaced || 0;
    }
    const skipped = parsed.skipped ? `\n${setupText('صفوف بلا اسم تم تخطيها', 'Rows without a name skipped')}: ${parsed.skipped}` : '';
    const stockNote = stockReplaced
      ? `\n${setupText('تم استبدال المخزون', 'Stock replaced')}: ${stockReplaced}`
      : `\n${setupText('تم الحفاظ على المخزون الحالي', 'Current stock kept')}: ${stockKept}`;
    alert(`${t('import_csv')} ✓  +${inserted}  ↻${updated}${stockNote}${skipped}`);
    await loadData();
    if (state.products.length >= 8000) state.needsDesktop = true;
    render();
    maybeShowDesktopPrompt();
  } catch (e) {
    alert(e.message || String(e));
  }
}

function makeBarcode() {
  let body = '200';
  for (let i = 0; i < 9; i++) body += Math.floor(Math.random() * 10);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 === 0 ? 1 : 3);
  return body + String((10 - (sum % 10)) % 10);
}
function productForm(product) {
  const store = state.settings.store || {};
  const vatIncluded = store.vat_included !== false;
  const vatEnabled = store.vat_enabled !== false;
  const p = product || { name_ar: '', name_en: '', category: '', barcode: '', unit: '', price: '', cost: 0, stock: 0, low_stock: 5, expiry: '', stop_sale: 0, note: '', discount: 0, tax: 15, active: 1 };
  const taxOn = Number(p.tax ?? 15) > 0;
  const shownPrice = (!vatIncluded && taxOn && p.id && p.price) ? Math.round(p.price / 1.15) : p.price;
  $modal.innerHTML = `
  <div class="modal-back"><div class="modal" style="max-width:680px">
    <h2>${product ? t('edit') : t('add_product')}</h2>
    <div class="err" id="pf-err" hidden></div>
    <label class="field"><span>${t('barcode')}</span>
      <div class="row">
        <input class="grow" id="pf-barcode" dir="ltr" value="${esc(p.barcode || '')}" autocomplete="off" placeholder="${t('barcode_input')}">
        <button type="button" class="btn line sm" id="pf-gen">${t('generate_barcode')}</button>
      </div>
    </label>
    <div class="row">
      <label class="field grow"><span class="req">${t('name_ar')}</span><input id="pf-ar" value="${esc(p.name_ar)}"></label>
      <label class="field grow"><span class="req">${t('name_en')}</span><input id="pf-en" dir="ltr" value="${esc(p.name_en)}"></label>
    </div>
    <div class="row">
      <label class="field grow"><span class="req">${t('price')}</span><input id="pf-price" type="number" min="0" step="0.01" value="${shownPrice ? money(shownPrice) : ''}"></label>
      <label class="field grow"><span>${t('cost')}</span><input id="pf-cost" type="number" min="0" step="0.01" value="${p.cost ? money(p.cost) : ''}"></label>
    </div>
    <p class="muted" style="font-size:12px;margin:2px 0 6px">${vatIncluded ? t('price_includes_vat') : t('price_excludes_vat')}</p>
    <div class="row">
      <label class="field grow"><span>${t('stock')}</span><input id="pf-stock" type="number" min="0" value="${p.stock}"></label>
      <label class="field grow"><span>${t('low_stock')}</span><input id="pf-low" type="number" min="0" value="${p.low_stock}"></label>
    </div>
    <label class="row" style="margin:8px 0"><input type="checkbox" id="pf-vat" ${taxOn ? 'checked' : ''} ${vatEnabled ? '' : 'disabled'}> <span>${t('apply_vat')}</span></label>
    ${vatEnabled ? '' : `<p class="muted" style="font-size:12px;margin:0 0 6px">${t('vat_disabled_note')}</p>`}
    <details class="advanced">
      <summary>${t('more_details')}</summary>
      <div class="row">
        <label class="field grow"><span>${t('category')}</span><input id="pf-cat" value="${esc(p.category)}"></label>
        <label class="field grow"><span>${t('unit')}</span><input id="pf-unit" value="${esc(p.unit || '')}" placeholder="1 kg / 250 ml"></label>
      </div>
      <div class="row">
        <label class="field grow"><span>${t('wholesale')}</span><input id="pf-wholesale" type="number" min="0" step="0.5" value="${p.wholesale ? money(p.wholesale) : ''}"></label>
        <label class="field grow"><span>SKU</span><input id="pf-sku" dir="ltr" value="${esc(p.sku || '')}"></label>
        <label class="field grow"><span>${t('variant')}</span><input id="pf-variant" value="${esc(p.variant_label || '')}" placeholder="Size / colour"></label>
      </div>
      <div class="row">
        <label class="field grow"><span>${t('expiry')}</span><input id="pf-expiry" type="date" value="${esc(p.expiry || '')}"></label>
        <label class="field grow"><span>${t('discount_pct')}</span><input id="pf-discount" type="number" min="0" max="100" value="${Number(p.discount) || 0}"></label>
      </div>
      <label class="field"><span>${t('supplier')}</span><select id="pf-supplier"><option value="">-</option>${(state.suppliers || []).map((sp) =>
        `<option value="${sp.id}"${sp.id === p.supplier_id ? ' selected' : ''}>${esc(sp.name)}</option>`).join('')}</select></label>
      <label class="field"><span>${t('notes')}</span><input id="pf-note" value="${esc(p.note || '')}"></label>
      <label class="field"><span>${t('description')}</span><input id="pf-desc" value="${esc(p.description || '')}"></label>
      <div class="row">
        <label class="row"><input type="checkbox" id="pf-stop" ${p.stop_sale ? 'checked' : ''}> <span>${t('stop_sale')}</span></label>
        <label class="row"><input type="checkbox" id="pf-active" ${p.active ? 'checked' : ''}> <span>${t('active')}</span></label>
      </div>
    </details>
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="pf-save">${t('save')}</button>
      <button class="btn line" id="pf-cancel">${t('cancel')}</button>
    </div>
  </div></div>`;
  document.getElementById('pf-gen').addEventListener('click', () => {
    document.getElementById('pf-barcode').value = makeBarcode();
  });
  // Scanner flow: barcode is focused first; the scanner's Enter (or Tab) jumps to the name in the interface language.
  const pfBarcode = document.getElementById('pf-barcode');
  const pfName = () => document.getElementById(state.lang === 'ar' ? 'pf-ar' : 'pf-en');
  pfBarcode.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); pfName().focus(); }
  });
  // Enter keeps moving to the next empty required (*) field; once all are filled, Enter saves.
  document.getElementById('pf-ar').closest('.modal').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.id === 'pf-barcode' || e.target.tagName !== 'INPUT' || e.target.type === 'checkbox') return;
    e.preventDefault();
    const order = state.lang === 'ar' ? ['pf-ar', 'pf-en', 'pf-price'] : ['pf-en', 'pf-ar', 'pf-price'];
    const empty = order.map((id) => document.getElementById(id)).find((el) => el && !el.value.trim());
    if (!empty) { document.getElementById('pf-save').click(); return; }
    if (empty !== e.target) empty.focus();
  });
  // Focus the barcode box on open, but never steal focus from a field the user
  // already clicked or tapped.
  setTimeout(() => {
    const id = document.getElementById('pf-barcode');
    if (!id) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== id && active.closest?.('.modal')) return;
    id.focus();
    if (product) id.select();
  }, 30);
  document.getElementById('pf-cancel').addEventListener('click', () => { $modal.innerHTML = ''; });
  document.getElementById('pf-save').addEventListener('click', async () => {
    const barcodeBox = document.getElementById('pf-barcode');
    if (!barcodeBox.value.trim()) barcodeBox.value = makeBarcode();
    const arBox = document.getElementById('pf-ar');
    const enBox = document.getElementById('pf-en');
    if (!arBox.value.trim() && !enBox.value.trim()) {
      toast(t('name_required_hint'), true);
      arBox.focus();
      return;
    }
    const taxChecked = document.getElementById('pf-vat').checked;
    let price = toHalalas(document.getElementById('pf-price').value);
    if (vatEnabled && !vatIncluded && taxChecked) price = Math.round(price * 1.15);
    const body = {
      branch_id: state.branchId,
      name_ar: document.getElementById('pf-ar').value,
      name_en: document.getElementById('pf-en').value,
      category: document.getElementById('pf-cat').value,
      barcode: barcodeBox.value.trim(),
      unit: document.getElementById('pf-unit').value.trim(),
      price,
      cost: toHalalas(document.getElementById('pf-cost').value),
      stock: Number(document.getElementById('pf-stock').value) || 0,
      low_stock: Number(document.getElementById('pf-low').value) || 0,
      expiry: document.getElementById('pf-expiry').value,
      stop_sale: document.getElementById('pf-stop').checked,
      note: document.getElementById('pf-note').value.trim(),
      wholesale: toHalalas(document.getElementById('pf-wholesale').value),
      sku: document.getElementById('pf-sku').value.trim(),
      variant_label: document.getElementById('pf-variant').value.trim(),
      supplier_id: Number(document.getElementById('pf-supplier').value) || null,
      description: document.getElementById('pf-desc').value.trim(),
      discount: Number(document.getElementById('pf-discount').value) || 0,
      tax: vatEnabled ? (taxChecked ? 15 : 0) : (p.tax ?? 15),
      active: document.getElementById('pf-active').checked,
    };
    try {
      if (product) await api('PUT', `/api/products/${product.id}`, body);
      else await api('POST', '/api/products', body);
      $modal.innerHTML = '';
      await loadData(); render();
    } catch (e) {
      const err = document.getElementById('pf-err');
      err.textContent = e.message; err.hidden = false;
    }
  });
}

// ---------- sales ----------
async function loadSales() {
  const res = await api('GET', `/api/sales?from=${dayStart(state.range.from)}&to=${dayEnd(state.range.to)}&limit=200&branch=${state.branchId}`);
  state.sales = res.sales;
}
function viewSales() {
  const rows = [];
  const cards = [];
  state.sales.forEach((s) => {
    const refunded = Number(s.refunded) || 0;
    const fullyRefunded = s.status !== 'voided' && refunded > 0 && refunded >= s.total;
    const partlyRefunded = s.status !== 'voided' && refunded > 0 && refunded < s.total;
    const statusPill = s.status === 'voided'
      ? `<span class="pill no">${t('voided')}</span>`
      : fullyRefunded
        ? `<span class="pill refunded">${t('refunded')}</span>`
        : partlyRefunded
          ? `<span class="pill partial">${t('partial_refund')}</span>`
          : `<span class="pill">${t('completed')}</span>`;
    const canRefund = s.status === 'completed' && !fullyRefunded && can('sales.return');
    const refundNote = refunded > 0 ? `<div class="muted" style="font-size:11px;margin-top:2px">${money(refunded)}</div>` : '';
    rows.push(`
    <tr class="${s.status === 'voided' ? 'voided' : ''}">
      <td>${esc(s.number)}</td><td>${fmtTime(s.ts)}</td><td>${money(s.total)}</td>
      <td>${payName(s.payment)}</td>
      <td>${statusPill}${refundNote}</td>
      <td class="row" style="justify-content:flex-end">
        <button class="btn sm" data-sale="${s.id}">${t('view_r')}</button>
        ${canRefund ? `<button class="btn line sm" data-return="${s.id}">${t('refund')}</button>` : ''}
      </td>
    </tr>`);
    cards.push(`
    <div class="sale-card${s.status === 'voided' ? ' voided' : ''}">
      <div class="sale-card-top"><b>${esc(s.number)}</b><span class="sale-card-status">${statusPill}${refundNote}</span></div>
      <div class="sale-card-mid"><strong>${money(s.total)}</strong><span class="muted">${payName(s.payment)} · ${fmtTime(s.ts)}</span></div>
      <div class="sale-card-actions">
        <button class="btn sm" data-sale="${s.id}">${t('view_r')}</button>
        ${canRefund ? `<button class="btn line sm" data-return="${s.id}">${t('refund')}</button>` : ''}
      </div>
    </div>`);
  });
  return `
  <div class="card">
    <h2>${t('sales')}</h2>
    <div class="row" style="margin-bottom:12px">
      <label class="field grow"><span>${t('from')}</span><input type="date" id="sale-from" value="${state.range.from}"></label>
      <label class="field grow"><span>${t('to')}</span><input type="date" id="sale-to" value="${state.range.to}"></label>
      <button class="btn" id="sale-apply" style="margin-top:18px">${t('apply')}</button>
    </div>
    <div class="sale-table-wrap" style="overflow:auto"><table class="list">
      <thead><tr><th>${t('number')}</th><th>${t('time')}</th><th>${t('total')}</th><th>${t('payment')}</th><th>${t('status')}</th><th></th></tr></thead>
      <tbody>${rows.join('') || `<tr><td colspan="6" class="muted">-</td></tr>`}</tbody></table></div>
    <div class="sale-cards">${cards.join('') || `<p class="muted">-</p>`}</div>
  </div>`;
}
async function wireSales() {
  if (!state.loaded.sales) {
    state.loaded.sales = true;
    try { await loadSales(); render(); return; } catch { /* shown below */ }
  }
  const apply = async () => {
    state.range.from = document.getElementById('sale-from').value || todayStr();
    state.range.to = document.getElementById('sale-to').value || todayStr();
    await loadSales(); render();
  };
  document.getElementById('sale-apply')?.addEventListener('click', apply);
  $app.querySelectorAll('[data-sale]').forEach((b) => b.addEventListener('click', async () => {
    const res = await api('GET', `/api/sales/${b.dataset.sale}`);
    showReceipt(res.sale, res.items);
  }));
  $app.querySelectorAll('[data-return]').forEach((b) => b.addEventListener('click', () => returnForm(Number(b.dataset.return))));
}

async function returnForm(saleId) {
  let res;
  try { res = await api('GET', `/api/sales/${saleId}`); }
  catch (e) { return toast(e.message, true); }
  const items = res.items || [];
  const nameOf = (i) => (state.lang === 'ar' ? i.name_ar : i.name_en || i.name_ar);
  // A sale-level discount lowers the paid amount, so show and refund the paid price.
  const isCreditSale = res.sale?.payment === 'credit';
  // A synced sale line can have no product id on this device. Each line is then
  // its own group (keyed by its row), and the server matches it by row index.
  const isPid = (v) => Number.isInteger(Number(v)) && Number(v) > 0;
  const lineKey = (i, idx) => (isPid(i.product_id) ? `p:${Number(i.product_id)}` : `i:${idx}`);
  const soldByKey = new Map();
  items.forEach((it, idx) => {
    const key = lineKey(it, idx);
    const cur = soldByKey.get(key) || { id: isPid(it.product_id) ? Number(it.product_id) : 1e9 + idx, qty: 0, value: 0 };
    cur.qty = roundQty(cur.qty + (Number(it.qty) || 0));
    cur.value += Math.round(Number(it.line_total ?? (Number(it.price) || 0) * (Number(it.qty) || 0))) || 0;
    soldByKey.set(key, cur);
  });
  // Share the exact sale total across the lines, the same way the server does,
  // so a discounted sale with several products never shows a total off by one halala.
  const paidByKey = (() => {
    const target = Number(res.sale?.total) || 0;
    const list = [...soldByKey.entries()].sort((a, b) => a[1].id - b[1].id)
      .map(([key, v]) => ({ id: v.id, key, weight: Number(v.value) || 0 }));
    const out = new Map();
    if (!list.length) return out;
    const totalWeight = list.reduce((sum, g) => sum + g.weight, 0);
    if (totalWeight <= 0) { for (const g of list) out.set(g.key, 0); out.set(list[0].key, target); return out; }
    const parts = list.map((g) => {
      const exact = (target * g.weight) / totalWeight;
      const base = Math.floor(exact);
      return { id: g.id, key: g.key, base, frac: exact - base };
    });
    let left = target - parts.reduce((sum, p) => sum + p.base, 0);
    parts.sort((a, b) => b.frac - a.frac || a.id - b.id);
    for (let i = 0; i < parts.length && left > 0; i++, left--) parts[i].base += 1;
    for (const p of parts) out.set(p.key, p.base);
    return out;
  })();
  const refundUnit = (key) => {
    const sold = soldByKey.get(key);
    return sold && sold.qty > 0 ? Math.round((paidByKey.get(key) || 0) / sold.qty) : 0;
  };
  const returnedByKey = new Map();
  for (const ri of res.return_items || []) {
    let key;
    if (isPid(ri.product_id)) key = `p:${Number(ri.product_id)}`;
    else {
      const idx = items.findIndex((it) => !isPid(it.product_id)
        && String(it.name_ar || '') === String(ri.name_ar || '')
        && String(it.name_en || '') === String(ri.name_en || ''));
      if (idx < 0) continue;
      key = `i:${idx}`;
    }
    const cur = returnedByKey.get(key) || { qty: 0, value: 0 };
    cur.qty = roundQty(cur.qty + (Number(ri.qty) || 0));
    cur.value += Math.round(Number(ri.line_total) || 0);
    returnedByKey.set(key, cur);
  }
  const leftByKey = new Map();
  for (const [key, v] of soldByKey) leftByKey.set(key, Math.max(0, roundQty(v.qty - (returnedByKey.get(key)?.qty || 0))));
  const rows = items.map((i, idx) => {
    const key = lineKey(i, idx);
    const left = leftByKey.get(key) || 0;
    const maxQty = roundQty(Math.min(Number(i.qty) || 0, left));
    leftByKey.set(key, roundQty(left - maxQty));
    const disabled = maxQty <= 0;
    return `<tr>
      <td><input type="checkbox" class="ret-pick" data-idx="${idx}" ${disabled ? 'disabled' : 'checked'}></td>
      <td>${esc(nameOf(i))}</td>
      <td class="muted">${i.qty}</td>
      <td><input class="ret-qty" data-idx="${idx}" type="number" min="0.001" max="${maxQty}" step="any" value="${disabled ? 0 : maxQty}" style="width:74px" ${disabled ? 'disabled' : ''}></td>
      <td>${money(refundUnit(key))}</td>
    </tr>`;
  }).join('');
  openModal(`
    <h2>${t('refund')} · ${esc(res.sale.number)}</h2>
    <p class="muted" style="font-size:12.5px">${t('refund_hint')}</p>
    <div class="err" id="ret-err" hidden></div>
    <table class="list"><thead><tr><th></th><th>${t('product')}</th><th>${t('qty')}</th><th>${t('refund_qty')}</th><th>${t('price')}</th></tr></thead>
      <tbody>${rows}</tbody></table>
    <div class="row" style="margin-top:10px">
      <label class="field grow"><span>${t('refund_method')}</span><select id="ret-method" ${isCreditSale ? 'disabled' : ''}>
        ${isCreditSale
          ? `<option value="account" selected>${t('credit')}</option>`
          : `<option value="cash">${t('cash')}</option><option value="card">${t('card')}</option>
        <option value="mada">${t('mada')}</option><option value="account">${t('credit')}</option>`}</select></label>
      <label class="field grow"><span>${t('reason')}</span><input id="ret-reason"></label>
    </div>
    <div class="ret-summary"><span>${t('refund_total')}</span><b id="ret-total">${money(0)}</b></div>
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="ret-save">${t('refund')}</button>
      <button class="btn line" id="ret-cancel">${t('cancel')}</button>
    </div>`);
  // Find the checkbox and its quantity input by row, so the read does not depend
  // on CSS attribute selectors that some older WebViews handle poorly.
  const boxFor = (idx) => {
    for (const b of document.querySelectorAll('.ret-pick')) {
      if (Number(b.dataset.idx) === idx) return b;
    }
    return null;
  };
  // Read the quantity input by its own data-idx, so the lookup never depends on
  // DOM traversal helpers (Element.closest) that some WebViews lack.
  const inputFor = (idx) => {
    for (const inp of document.querySelectorAll('.ret-qty')) {
      if (Number(inp.dataset.idx) === idx) return inp;
    }
    return null;
  };
  const pickedLines = () => {
    const products = new Map();
    const lines = [];
    items.forEach((item, idx) => {
      const box = boxFor(idx);
      // Qty drives inclusion: a row with a positive quantity is refunded. This
      // keeps working even when a checkbox's checked state is not reported by
      // an older WebView.
      if (!box || box.disabled) return;
      const input = inputFor(idx);
      const max = Number(input?.max) || 0;
      const raw = Number(input?.value);
      const qty = Number.isFinite(raw) && raw > 0 ? roundQty(Math.min(max > 0 ? max : raw, raw)) : 0;
      if (qty <= 0) return;
      if (isPid(item.product_id)) {
        const pid = Number(item.product_id);
        products.set(pid, roundQty((products.get(pid) || 0) + qty));
      } else {
        lines.push({ index: idx, qty });
      }
    });
    return [...products].map(([product_id, qty]) => ({ product_id, qty })).concat(lines);
  };
  const totalOf = () => {
    let sum = 0;
    for (const line of pickedLines()) {
      const key = line.product_id !== undefined ? `p:${line.product_id}` : `i:${line.index}`;
      const sold = soldByKey.get(key);
      if (!sold || sold.qty <= 0) continue;
      const returned = returnedByKey.get(key) || { qty: 0, value: 0 };
      const done = Math.min(sold.qty, returned.qty + line.qty);
      // Same cumulative calculation as the server, so the shown total is exact.
      sum += Math.max(0, Math.round(((paidByKey.get(key) || 0) * done) / sold.qty) - returned.value);
    }
    return sum;
  };
  const paint = () => {
    const total = totalOf();
    document.getElementById('ret-total').textContent = money(total);
    const save = document.getElementById('ret-save');
    save.textContent = `${t('refund')} ${money(total)}`;
    save.disabled = !pickedLines().length;
  };
  document.querySelectorAll('.ret-pick').forEach((box) => {
    box.addEventListener('change', () => {
      const input = inputFor(Number(box.dataset.idx));
      if (input) {
        const max = Number(input.max) || 0;
        if (box.checked) {
          if ((Number(input.value) || 0) <= 0 && max > 0) input.value = String(max);
        } else {
          input.value = '0';
        }
      }
      paint();
    });
    box.addEventListener('click', () => { setTimeout(paint, 0); });
  });
  const syncBox = (input) => {
    const box = boxFor(Number(input.dataset.idx));
    if (box && !box.disabled) box.checked = (Number(input.value) || 0) > 0;
  };
  document.querySelectorAll('.ret-qty').forEach((input) => {
    input.addEventListener('change', () => { syncBox(input); paint(); });
    input.addEventListener('input', () => { syncBox(input); paint(); });
  });
  paint();
  document.getElementById('ret-cancel').addEventListener('click', closeModal);
  document.getElementById('ret-save').addEventListener('click', async () => {
    const lines = pickedLines();
    if (!lines.length) return modalError('ret-err', new Error(t('return_none')));
    const save = document.getElementById('ret-save');
    save.disabled = true;
    try {
      const res = await api('POST', '/api/returns', {
        sale_id: saleId, items: lines,
        refund_method: document.getElementById('ret-method').value,
        reason: document.getElementById('ret-reason').value.trim(),
        branch_id: state.branchId,
      });
      closeModal();
      state.report = null; state.dashboard = null; state.loaded = {};
      await loadData();
      await loadSales();
      render();
      toast(`${t('refunded')} · ${res.return?.number || money(res.return?.total || 0)}`);
    } catch (e) { modalError('ret-err', e); save.disabled = false; }
  });
}

// ---------- reports ----------
function viewReports() {
  const r = state.report;
  const sellerName = state.settings?.seller?.name || '';
  const low = state.products
    .filter((p) => p.active && p.stock <= p.low_stock)
    .sort((a, b) => a.stock - b.stock)
    .slice(0, 8);
  const lowRows = low.map((p) => `<tr><td><b>${esc(state.lang === 'ar' ? p.name_ar : p.name_en || p.name_ar)}</b></td><td><span class="badge${p.stock <= 0 ? ' out' : ' low'}">${p.stock}</span></td><td>${p.low_stock}</td></tr>`).join('');
  const head = `
    <div class="card dash-head">
      <div class="grow"><h2>${t('dashboard')}</h2><p class="muted">${esc(sellerName)}</p></div>
      <div class="row">
        <input type="date" id="rep-from" value="${state.range.from}">
        <input type="date" id="rep-to" value="${state.range.to}">
        <button class="btn line" id="rep-apply">${t('apply')}</button>
        <button class="btn brass" id="dash-sell">${t('start_selling')}</button>
      </div>
    </div>`;
  if (!r) return `${head}<div class="card"><p class="muted">…</p></div>`;
  const stats = [
    [t('gross_t'), money(r.totals.gross)], [t('sales_count'), r.totals.count],
    [t('avg_t'), money(r.totals.count ? Math.round(r.totals.total / r.totals.count) : 0)],
    [t('net_t'), money(r.totals.net)], [t('vat_t'), money(r.totals.vat)],
    [t('returns_t'), money(r.totals.returns || 0)],
    [t('net_after_returns'), money(r.totals.netAfterReturns ?? r.totals.total)],
  ].map(([k, v]) => `<div class="stat"><div class="v">${v}</div><div class="k">${k}</div></div>`).join('');
  const payments = Object.entries(r.byPayment).map(([k, v]) => `<tr><td>${t(k)}</td><td>${money(v)}</td></tr>`).join('');
  const top = r.top.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.qty}</td><td>${money(p.total)}</td></tr>`).join('');
  return `${head}
    <div class="stats">${stats}</div>
    <div class="dash-cols">
      <div class="card"><h3>${t('by_payment')}</h3>
        <table class="list"><tbody>${payments || '<tr><td class="muted">-</td></tr>'}</tbody></table></div>
      <div class="card"><h3>${t('top_products')}</h3>
        <table class="list"><tbody>${top || '<tr><td class="muted">-</td></tr>'}</tbody></table></div>
    </div>
    <div class="card"><h3>${t('low_stock_alerts')}</h3>
      <table class="list"><thead><tr><th>${t('inventory')}</th><th>${t('stock')}</th><th>${t('low_stock')}</th></tr></thead>
      <tbody>${lowRows || `<tr><td class="muted" colspan="3">${t('no_alerts')}</td></tr>`}</tbody></table>
    </div>`;
}
function wireReports() {
  if (!state.reportLoaded) {
    state.reportLoaded = true;
    api('GET', `/api/report?from=${dayStart(state.range.from)}&to=${dayEnd(state.range.to)}&branch=${state.branchId}`)
      .then((r) => { state.report = r; render(); }).catch(() => {});
  }
  document.getElementById('dash-sell')?.addEventListener('click', () => { state.view = 'pos'; render(); });
  document.getElementById('rep-apply')?.addEventListener('click', async () => {
    state.range.from = document.getElementById('rep-from').value || todayStr();
    state.range.to = document.getElementById('rep-to').value || todayStr();
    state.report = await api('GET', `/api/report?from=${dayStart(state.range.from)}&to=${dayEnd(state.range.to)}&branch=${state.branchId}`);
    render();
  });
}

// ---------- settings ----------
function subDateTime(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  const fmt = new Intl.DateTimeFormat(state.lang === 'ar' ? 'ar-SA' : state.lang === 'ur' ? 'ur-PK' : state.lang === 'bn' ? 'bn-BD' : 'en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
    timeZone: 'Asia/Riyadh',
  });
  return fmt.format(d);
}
function subscriptionCard() {
  const sub = state.subscription;
  if (!sub || (!sub.number && !sub.endsAt)) return '';
  const days = sub.endsAt ? Math.ceil((sub.endsAt - Date.now()) / 86400000) : null;
  const left = days === null ? '' : days > 1
    ? t('sub_days_left').replace('{n}', days)
    : (days === 1 ? t('sub_day_left') : t('sub_ended'));
  return `<div class="card sub-card">
    <div class="sub-main">
      <span class="sub-label">${t('sub_number')}</span>
      <strong class="sub-number" dir="ltr">${esc(sub.number || '-')}</strong>
    </div>
    <div class="sub-main">
      <span class="sub-label">${t('sub_expires')}</span>
      <strong class="sub-expiry">${sub.endsAt ? esc(subDateTime(sub.endsAt)) : t('sub_none')}</strong>
      ${left ? `<small class="muted">${esc(left)}</small>` : ''}
    </div>
    ${sub.plan ? `<div class="sub-main"><span class="sub-label">${t('sub_plan')}</span><strong>${esc(sub.plan)}</strong></div>` : ''}
    <span class="pill ${sub.expired ? 'no' : ''}">${sub.expired ? t('sub_ended') : t('sub_active')}</span>
  </div>`;
}
function viewSettings() {
  const s = state.settings;
  const seller = s.seller || {};
  const st = s.store || {};
  const r = s.receipt || {};
  const activeTab = state.settingsTab || 'store';
  const panel = (tab) => `settings-panel${tab === activeTab ? ' is-active' : ''}`;
  const tabBtn = (key, label) => `<button type="button" data-stab="${key}" class="${key === activeTab ? 'is-active' : ''}" aria-pressed="${key === activeTab ? 'true' : 'false'}">${label}</button>`;
  const taxFrom = state.taxRange?.from || `${todayStr().slice(0, 8)}01`;
  const taxTo = state.taxRange?.to || todayStr();
  const sectionHead = (num, title, hint) => `<div class="settings-block-head">
    <span class="settings-num">${num}</span>
    <div><h2>${title}</h2><p>${hint}</p></div>
  </div>`;
  return `
  <div class="settings-page">
    <header class="settings-head">
      <div>
        <span class="settings-eyebrow">${t('app')}</span>
        <h1>${t('settings')}</h1>
        <p>${t('settings_intro')}</p>
      </div>
      <nav class="settings-nav" aria-label="${t('settings')}">
        ${tabBtn('store', t('settings_group_business'))}
        ${can('settings.manage') ? tabBtn('receipt', t('settings_group_receipt')) : ''}
        ${can('settings.manage') ? tabBtn('devices', state.lang === 'ar' ? 'الأجهزة والطابعات' : 'Devices & printers') : ''}
        ${can('settings.manage') ? tabBtn('tax', state.lang === 'ar' ? 'الإقرار الضريبي' : 'Tax return') : ''}
        ${can('settings.manage') ? tabBtn('automation', state.lang === 'ar' ? 'الأتمتة' : 'Automation') : ''}
        ${tabBtn('system', t('settings_group_system'))}
      </nav>
    </header>
    ${subscriptionCard()}

    <section class="${panel('store')} settings-block" data-spanel="store" id="settings-business">
      ${sectionHead('01', t('settings_group_business'), t('settings_group_business_hint'))}
      <div class="card">
        <div class="err" id="set-err" hidden></div>
        <div class="settings-subhead">${t('business_identity')}</div>
        <label class="field"><span class="req">${t('seller_name')}</span><input id="se-name" value="${esc(seller.name || '')}" readonly></label>
        <p class="muted" style="font-size:12px;margin:2px 0 8px">${setupText('يُدار اسم المتجر من الإدارة. تواصل مع الإدارة لتغييره.', 'The store name is managed by the administrator. Contact the administrator to change it.')}</p>
        <label class="field"><span>${t('store_logo')}</span><input id="se-logo" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <p class="muted" style="font-size:12px;margin:2px 0 8px">${t('logo_hint')}</p>
        <input type="hidden" id="se-logo-value" value="${esc(seller.logo || '')}">
        <div class="row" id="se-logo-row" style="margin-bottom:8px" ${seller.logo ? '' : 'hidden'}>
          <img id="se-logo-img" ${seller.logo ? `src="${esc(seller.logo)}"` : ''} alt="" style="max-width:180px;max-height:72px;object-fit:contain;border:1px solid var(--line);padding:4px;background:#fff">
          <button type="button" class="btn line sm" id="se-logo-remove">${t('remove_logo')}</button>
        </div>
        <div class="settings-form-grid">
          <label class="field"><span>${t('vat_no')}</span><input id="se-vat" dir="ltr" value="${esc(seller.vat || '')}" placeholder="3xxxxxxxxxxxxx3"></label>
        </div>
        <div class="settings-subhead">${t('business_address')}</div>
        <div class="settings-form-grid">
          <label class="field span-2"><span>${t('address')}</span><input id="se-addr" value="${esc(seller.address || '')}"></label>
          <label class="field"><span>${t('street_name')}</span><input id="se-street" value="${esc(seller.street || '')}"></label>
          <label class="field"><span>${t('building_no')}</span><input id="se-building" dir="ltr" value="${esc(seller.building || '')}" placeholder="0000"></label>
          <label class="field"><span>${t('district')}</span><input id="se-district" value="${esc(seller.district || '')}"></label>
          <label class="field"><span>${t('city')}</span><input id="se-city" value="${esc(seller.city || '')}"></label>
          <label class="field"><span>${t('postal')}</span><input id="se-postal" dir="ltr" value="${esc(seller.postal || '')}" placeholder="00000"></label>
        </div>
        <div class="settings-subhead">${t('invoice_numbering')}</div>
        <div class="settings-form-grid">
          <label class="field"><span>${t('prefix')}</span><input id="se-prefix" dir="ltr" value="${esc(s.prefix || 'SNS')}"></label>
        </div>
        <button class="btn" id="se-save">${t('save')}</button>
      </div>
    </section>

    <section class="${panel('store')} settings-block" data-spanel="store" id="settings-store">
      ${sectionHead('02', t('settings_group_store'), t('settings_group_store_hint'))}
      <div class="card">
        <h2>${t('branch_settings')}</h2>
        <div class="err" id="store-err" hidden></div>
        <div class="settings-subhead">${t('store_contact')}</div>
        <div class="settings-form-grid">
          <label class="field"><span>${t('phone')}</span><input id="st-phone" dir="ltr" value="${esc(st.phone || '')}"></label>
          <label class="field"><span>${t('email')}</span><input id="st-email" type="email" dir="ltr" value="${esc(st.email || '')}"></label>
        </div>
        <div class="settings-subhead">${t('currency_precision')}</div>
        <div class="settings-form-grid settings-form-grid-3">
          <label class="field"><span>${t('currency_name')}</span><input id="st-currency" value="${esc(st.currency || 'SAR')}"></label>
          <label class="field"><span>${t('decimal_currency')}</span><select id="st-cur-dec">${[0,2,3].map((n) => `<option value="${n}" ${Number(st.currency_decimals ?? 2) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
          <label class="field"><span>${t('decimal_quantity')}</span><select id="st-qty-dec">${[0,2,3].map((n) => `<option value="${n}" ${Number(st.quantity_decimals ?? 2) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        </div>
        <div class="settings-subhead">${t('tax_settings')}</div>
        <label class="row" style="margin:4px 0"><input type="checkbox" id="st-vat-enabled" ${st.vat_enabled !== false ? 'checked' : ''}> <span>${t('vat_enabled_label')}</span></label>
        <label class="row" style="margin:4px 0"><input type="checkbox" id="st-vat-included" ${st.vat_included !== false ? 'checked' : ''}> <span>${t('vat_included_label')}</span></label>
        <p class="muted" style="font-size:12px;margin:0 0 6px">${st.vat_included !== false ? t('price_includes_vat') : t('price_excludes_vat')}</p>
        <div class="settings-subhead">${t('sales_behavior')}</div>
        <label class="row" style="margin:4px 0"><input type="checkbox" id="st-negative" ${st.allow_negative ? 'checked' : ''}> <span>${t('allow_negative')}</span></label>
        <label class="row" style="margin:4px 0"><input type="checkbox" id="st-expiry" ${st.expiry_alert !== false ? 'checked' : ''}> <span>${t('expiry_alert')}</span></label>
        <label class="row" style="margin:4px 0"><input type="checkbox" id="st-loss" ${st.allow_loss ? 'checked' : ''}> <span>${t('allow_loss')}</span></label>
        <label class="row" style="margin:4px 0"><input type="checkbox" id="st-profit" ${st.show_profit ? 'checked' : ''}> <span>${t('show_profit')}</span></label>
        <label class="row" style="margin:4px 0"><input type="checkbox" id="st-merge" ${st.merge_returns ? 'checked' : ''}> <span>${t('merge_returns')}</span></label>
        <div class="settings-subhead">${state.lang === 'ar' ? 'العمل بدون إنترنت' : 'Offline operation'}</div>
        <label class="row" style="margin:4px 0"><input type="checkbox" id="st-offline" ${st.offline_enabled !== false ? 'checked' : ''}> <span>${state.lang === 'ar' ? 'السماح ببيع الفواتير المؤهلة عند انقطاع الإنترنت' : 'Allow eligible sales while the internet is down'}</span></label>
        <label class="row" style="margin:4px 0"><input type="checkbox" id="st-offline-cash" ${st.offline_cash_only !== false ? 'checked' : ''}> <span>${state.lang === 'ar' ? 'بدون إنترنت: الدفع النقدي فقط' : 'Offline: cash payments only'}</span></label>
        <p class="muted" style="font-size:12px;margin:0 0 6px">${state.lang === 'ar' ? 'تُرسل الفواتير المحفوظة تلقائياً عند عودة الاتصال، ولا تتكرر الفاتورة أو تُخصم مرة ثانية.' : 'Queued sales sync automatically when the connection returns. The same sale is never recorded or deducted twice.'}</p>
        <button class="btn" id="store-save" style="margin-top:10px">${t('save')}</button>
      </div>
      <div class="card" id="settings-display" style="margin-top:10px">
        <h2>${setupText('حجم الخط', 'Text size')}</h2>
        <p class="muted" style="font-size:12.5px">${setupText('اختر حجماً أكبر للنصوص داخل التطبيق. يُحفظ هذا الإعداد على هذا الجهاز ومع نسختك الاحتياطية.', 'Choose a larger text size in the app. This setting is saved on this device and with your backup.')}</p>
        <label class="field" style="max-width:280px"><span>${setupText('حجم الخط', 'Font size')}</span><select id="ui-font">
          <option value="normal"${uiFontSize() === 'normal' ? ' selected' : ''}>${setupText('افتراضي', 'Default')}</option>
          <option value="large"${uiFontSize() === 'large' ? ' selected' : ''}>${setupText('أكبر', 'Large')}</option>
          <option value="xlarge"${uiFontSize() === 'xlarge' ? ' selected' : ''}>${setupText('أكبر كثيراً', 'Extra large')}</option>
        </select></label>
      </div>
    </section>

    ${can('settings.manage') ? `<section class="${panel('receipt')} settings-block" data-spanel="receipt" id="settings-receipt">
      ${sectionHead('03', t('settings_group_receipt'), t('settings_group_receipt_hint'))}
      <div class="card" style="margin-bottom:10px" id="print-preview-settings">
        <h2>${setupText('معاينات الطباعة', 'Print previews')}</h2>
        <p class="muted" style="font-size:12.5px">${setupText('اختر لكل نوع هل يظهر أولاً للمعاينة أم يُطبع مباشرة. تُحفظ الإعدادات على هذا الجهاز.', 'Choose for each type if it shows first for review or prints directly. Settings are saved on this device.')}</p>
        <div class="print-mode-row">
          <label><input type="checkbox" data-print-preview="receipt" ${printing && printing.getPreview && printing.getPreview('receipt') ? 'checked' : ''}> ${setupText('الإيصال', 'Receipt')}</label>
          <label><input type="checkbox" data-print-preview="report" ${printing && printing.getPreview && printing.getPreview('report') ? 'checked' : ''}> ${setupText('التقارير', 'Reports')}</label>
          <label><input type="checkbox" data-print-preview="label" ${printing && printing.getPreview && printing.getPreview('label') ? 'checked' : ''}> ${setupText('الملصقات', 'Labels')}</label>
        </div>
      </div>
      ${designerCard()}
    </section>` : ''}

    ${can('settings.manage') ? `<section class="${panel('devices')} settings-block" data-spanel="devices" id="settings-printers">
      ${sectionHead('04', state.lang === 'ar' ? 'الأجهزة · الطابعات' : 'Devices · Printers', state.lang === 'ar' ? 'طابعات Windows والشبكة و iPad' : 'Windows printers, network printers and iPad')}
      <div id="settings-printers-body">${printersUI ? printersUI.sectionHtml() : ''}</div>
    </section>` : ''}

    ${can('settings.manage') ? `<section class="${panel('tax')} settings-block" data-spanel="tax" id="settings-tax">
      ${sectionHead('05', state.lang === 'ar' ? 'الإقرار الضريبي' : 'Tax return', state.lang === 'ar' ? 'ضريبة القيمة المضافة على المبيعات والمرتجعات' : 'VAT on sales and refunds for the period')}
      <div class="card tax-return" id="tax-return-card">
        <div class="settings-form-grid settings-form-grid-3">
          <label class="field"><span>${state.lang === 'ar' ? 'من تاريخ' : 'From date'}</span><input type="date" id="tax-from" value="${esc(taxFrom)}"></label>
          <label class="field"><span>${state.lang === 'ar' ? 'إلى تاريخ' : 'To date'}</span><input type="date" id="tax-to" value="${esc(taxTo)}"></label>
          <label class="field"><span>${state.lang === 'ar' ? 'الفترة' : 'Period'}</span><select id="tax-quick">
            <option value="month">${state.lang === 'ar' ? 'هذا الشهر' : 'This month'}</option>
            <option value="quarter">${state.lang === 'ar' ? 'هذا الربع' : 'This quarter'}</option>
            <option value="year">${state.lang === 'ar' ? 'هذه السنة' : 'This year'}</option>
          </select></label>
        </div>
        <div class="row" style="margin:4px 0 10px">
          <button class="btn" id="tax-run">${state.lang === 'ar' ? 'احسب الإقرار' : 'Calculate tax return'}</button>
          <button class="btn line" id="tax-print" disabled>${t('print')}</button>
          <button class="btn line" id="tax-csv" disabled>${state.lang === 'ar' ? 'تنزيل CSV' : 'Download CSV'}</button>
        </div>
        <div id="tax-out" class="tax-out"><p class="muted">${state.lang === 'ar' ? 'اختر الفترة ثم احسب. يجمع النظام ضريبة المبيعات ويخصم ضريبة المرتجعات تلقائياً.' : 'Choose the period and calculate. The system adds VAT on sales and subtracts VAT on refunds automatically.'}</p></div>
      </div>
    </section>` : ''}

    ${can('settings.manage') ? `<section class="${panel('automation')} settings-block" data-spanel="automation" id="settings-automation">
      ${sectionHead('06', state.lang === 'ar' ? 'الأتمتة' : 'Automation', state.lang === 'ar' ? 'تحكم في التنبيهات والتقارير التلقائية' : 'Control automatic alerts and reports')}
      ${smart().automationCard()}
      ${alertsUI ? alertsUI.settingsCard() : ''}
      <div class="card" id="cloud-sync-card" style="margin-top:12px">
        <h2>${setupText('ملخص المبيعات السحابي', 'Cloud sales summary')}</h2>
        <p class="muted" style="font-size:12.5px">${setupText('يرسل ملخص اليوم تلقائياً كل يوم الساعة 11:30 صباحاً إلى متجرك الإلكتروني، ويمكنك إرساله يدوياً مرة واحدة إضافية في اليوم. كل إرسال يشمل المبيعات حتى وقته، لذا يضيف الإرسال الجديد ما بيع بعد الإرسال السابق. لا تُرسل أسماء المنتجات ولا الفواتير.', 'Sends today\'s summary to your online store automatically every day at 11:30 AM. You can also send it once more by hand each day. Each send includes the sales up to that moment, so a new send adds the sales made after the last one. No product names or invoices are sent.')}</p>
        <div class="err" id="cloud-sync-err" hidden></div>
        <div class="settings-form-grid">
          <label class="field span-2"><span>${setupText('رابط المتجر الإلكتروني', 'Online store link')}</span><input id="cloud-url" dir="ltr" placeholder="https://example.com/s/my-store"></label>
          <label class="field"><span>${setupText('البريد الإلكتروني', 'Email')}</span><input id="cloud-email" type="email" dir="ltr"></label>
          <label class="field"><span>${setupText('كلمة المرور', 'Password')}</span><input id="cloud-pass" type="password" autocomplete="off"></label>
        </div>
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:8px">
          <button class="btn line" id="cloud-connect">${setupText('ربط المتجر', 'Connect store')}</button>
          <button class="btn" id="cloud-sync-now">${setupText('إرسال ملخص اليوم', 'Send today summary')}</button>
        </div>
        <p class="muted" id="cloud-sync-status" style="font-size:12px;margin-top:8px"></p>
      </div>
    </section>` : ''}

    <section class="${panel('system')} settings-block" data-spanel="system" id="settings-system">
      ${sectionHead('07', t('settings_group_system'), t('settings_group_system_hint'))}
      <div class="settings-two-col">
        <div class="card">
          <h2>${setupText('النسخ الاحتياطي', 'Backup')}</h2>
          <p class="muted" style="font-size:12.5px">${setupText('احتفظ بنسخة من بيانات سوبرماركتك في مكان آمن. يساعدك هذا على استعادة مبيعاتك ومخزونك إذا توقف جهازك عن العمل.', 'Keep a copy of your supermarket data somewhere safe. This helps you recover your sales and inventory if your computer stops working.')}</p>
          <p class="backup-last" id="backup-last">${backupStatusText()}</p>
          <div class="row" style="gap:8px;flex-wrap:wrap">
            <button class="btn" id="backup-btn">${setupText('إنشاء نسخة احتياطية', 'Create Backup')}</button>
            <button class="btn line" id="restore-btn">${setupText('استعادة نسخة احتياطية', 'Restore Backup')}</button>
            <button class="btn line danger-text" id="reset-request-btn">${t('req_reset')}</button>
          </div>
          <input type="file" id="restore-file" accept=".json,application/json" hidden>
          <p class="muted" style="font-size:12px;margin-top:8px">${t('req_reset_hint')}</p>
        </div>
        <div class="card">
          <h2>${t('signin_card')}</h2>
          <p class="muted" style="font-size:12.5px">${setupText('لتغيير بريد الدخول أو كلمة المرور، تواصل مع الإدارة. لا يمكن تغييرهما من التطبيق.', 'To change the sign-in email or password, contact the administrator. They cannot be changed from the app.')}</p>
        </div>
      </div>
      <div class="card brand-banner" style="margin-top:12px">
        <img src="/brand/social/sns-pos-banner-1920x600.png" alt="SnS POS. Every sale, clearly managed." width="1920" height="600" loading="lazy">
      </div>
      ${state.needsDesktop && !window.snsDesktop ? `<div class="card" style="margin-top:12px">
        <h2>${state.lang === 'ar' ? 'تطبيق Windows' : 'Windows app'}</h2>
        <p class="muted" style="font-size:12.5px">${state.lang === 'ar' ? 'هذا المتجر كبير. استخدم تطبيق SnS PoS لـ Windows للبيع بدون إنترنت، ثم استعد النسخة الاحتياطية بعد موافقة الإدارة.' : 'This store is large. Use the SnS PoS Windows app for offline sales, then restore your backup after admin approval.'}</p>
        <a class="btn brass" href="/download" target="_blank" rel="noopener">${state.lang === 'ar' ? 'تنزيل تطبيق Windows' : 'Download Windows app'}</a>
      </div>` : ''}
      <div class="card" style="margin-top:12px">
        <h2>${setupText('ربط الأجهزة', 'Connect computers')}</h2>
        <p class="muted" style="font-size:12.5px">${setupText('شارك المنتجات بين جهازي كمبيوتر في المتجر بدون إنترنت. اختر دور هذا الجهاز.', 'Share products between computers in the store without internet. Choose this computer\'s role.')}</p>
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:8px">
          <select id="connector-role" class="input" style="min-width:180px">
            <option value="off">${setupText('معطّل', 'Off')}</option>
            <option value="inventory">${setupText('المخزون (يضيف المنتجات)', 'Inventory (adds products)')}</option>
            <option value="cashier">${setupText('الكاشير (يستقبل المنتجات)', 'Cashier (receives products)')}</option>
          </select>
          <button class="btn" id="connector-save">${setupText('حفظ', 'Save')}</button>
        </div>
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:8px">
          <select id="connector-mode" class="input" style="min-width:180px">
            <option value="builtin">${setupText('مدمج (في التطبيق)', 'Built-in (in app)')}</option>
            <option value="external">${setupText('خارجي (sidecar)', 'External (sidecar)')}</option>
          </select>
          <input id="connector-secret" class="input" style="min-width:260px" placeholder="${setupText('المفتاح المشترك', 'Shared secret')}">
          <button class="btn line" id="connector-gen">${setupText('توليد', 'Generate')}</button>
        </div>
        <p class="muted" style="font-size:12px;margin-top:4px" id="connector-mode-hint">${setupText('مدمج: يستخدم المزامنة المدمجة. خارجي: شغل local-sync.exe على كل جهاز.', 'Built-in uses the in-app sync. External: run local-sync.exe on each device.')}</p>
        <p class="muted" style="font-size:12px;margin-top:8px" id="connector-status">${setupText('الحالة: معطّل', 'Status: off')}</p>
      </div>
      <div class="card" style="margin-top:12px">${contactCard()}</div>
    </section>
  </div>`;
}
function previewReceipt() {
  const host = document.getElementById('receipt-preview');
  if (!host) return;
  const r = state.settings.receipt || {};
  const sample = {
    number: 'SNS-000001', iso: '2026-11-08T14:03:21+03:00', hijri: '٢٤ جمادى الآخرة ١٤٤٨',
    cashier: '-', payment: 'cash', gross: 2100, discount: 0, net: 1826, vat: 274, total: 2100,
    qr: 'DQpMTUlUIENBRkUH', hash: 'a1b2c3d4e5f6',
  };
  const items = [
    { name_ar: 'قهوة اليوم', name_en: 'Coffee of the Day', qty: 1, price: 1000, line_total: 1000, line_vat: 130, line_net: 870 },
    { name_ar: 'كروسان', name_en: 'Croissant', qty: 1, price: 1100, line_total: 1100, line_vat: 143, line_net: 957 },
  ];
  host.innerHTML = receiptHtml(sample, items, state.settings);
  void r;
}
function wireSettings() {
  smart().wireAutomation();
  document.getElementById('ui-font')?.addEventListener('change', (event) => {
    setUiFontSize(event.target.value);
    applyUiFont();
    toast(t('saved'));
  });
  document.getElementById('se-save')?.addEventListener('click', async () => {
    try {
      const logo = document.getElementById('se-logo-value').value;
      if (logo) localStorage.setItem(logoKey, logo);
      else localStorage.removeItem(logoKey);
      const res = await api('PUT', '/api/settings', {
        seller: {
          vat: document.getElementById('se-vat').value.trim(),
          address: document.getElementById('se-addr').value,
          street: document.getElementById('se-street').value,
          building: document.getElementById('se-building').value.trim(),
          district: document.getElementById('se-district').value,
          city: document.getElementById('se-city').value,
          postal: document.getElementById('se-postal').value.trim(),
          ...(logo ? {} : { logo: '' }),
        },
        prefix: document.getElementById('se-prefix').value.trim() || 'SNS',
      });
      state.settings = applyLocalLogo(res.settings); render();
    } catch (e) { settingsError(e); }
  });
  document.getElementById('se-logo')?.addEventListener('change', (event) => {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      alert(t('logo_type')); input.value = ''; return;
    }
    if (file.size > 102_400) {
      alert(t('logo_size')); input.value = ''; return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      document.getElementById('se-logo-value').value = String(reader.result || '');
      document.getElementById('se-logo-img').src = String(reader.result || '');
      document.getElementById('se-logo-row').hidden = false;
    };
    reader.onerror = () => alert(t('logo_type'));
    reader.readAsDataURL(file);
  });
  document.getElementById('se-logo-remove')?.addEventListener('click', () => {
    document.getElementById('se-logo-value').value = '';
    document.getElementById('se-logo-img').removeAttribute('src');
    document.getElementById('se-logo-row').hidden = true;
    const input = document.getElementById('se-logo');
    if (input) input.value = '';
  });
  document.getElementById('store-save')?.addEventListener('click', async () => {
    try {
      const res = await api('PUT', '/api/settings', {
        store: {
          phone: document.getElementById('st-phone').value.trim(),
          email: document.getElementById('st-email').value.trim(),
          currency: document.getElementById('st-currency').value.trim() || 'SAR',
          currency_decimals: Number(document.getElementById('st-cur-dec').value),
          quantity_decimals: Number(document.getElementById('st-qty-dec').value),
          allow_negative: document.getElementById('st-negative').checked,
          expiry_alert: document.getElementById('st-expiry').checked,
          allow_loss: document.getElementById('st-loss').checked,
          show_profit: document.getElementById('st-profit').checked,
          merge_returns: document.getElementById('st-merge').checked,
          offline_enabled: document.getElementById('st-offline').checked,
          offline_cash_only: document.getElementById('st-offline-cash').checked,
          vat_included: document.getElementById('st-vat-included').checked,
          vat_enabled: document.getElementById('st-vat-enabled').checked,
        },
      });
      state.settings = applyLocalLogo(res.settings); render();
    } catch (e) { storeError(e); }
  });
  document.getElementById('rc-save')?.addEventListener('click', async () => {
    try {
      const res = await api('PUT', '/api/settings', {
        receipt: {
          header_ar: document.getElementById('rc-har').value,
          header_en: document.getElementById('rc-hen').value,
          footer_ar: document.getElementById('rc-far').value,
          footer_en: document.getElementById('rc-fen').value,
          width: document.getElementById('rc-width').value,
          font: document.getElementById('rc-font').value,
          lang: document.getElementById('rc-lang').value,
          show_logo: document.getElementById('rc-logo').checked,
          show_hijri: document.getElementById('rc-hijri').checked,
          show_vat_lines: document.getElementById('rc-vat').checked,
          auto_print: document.getElementById('rc-auto').checked,
        },
      });
      state.settings = applyLocalLogo(res.settings); render();
    } catch (e) { settingsError(e); }
  });
  document.getElementById('reset-request-btn')?.addEventListener('click', () => requestApproval('reset_account', null, t('req_reset_label')));
  document.getElementById('restore-btn')?.addEventListener('click', () => document.getElementById('restore-file')?.click());
  document.getElementById('restore-file')?.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); } catch { return toast(setupText('هذا الملف ليس نسخة احتياطية من SnS. اختر الملف الذي حفظته سابقاً.', 'That file is not a SnS backup. Choose the backup file you saved earlier.'), true); }
    const verified = readBackupData(data);
    if (!verified) return toast(setupText('هذا الملف ليس نسخة احتياطية من SnS. اختر الملف الذي حفظته سابقاً.', 'That file is not a SnS backup. Choose the backup file you saved earlier.'), true);
    confirmRestore(data, verified, async () => {
      if (data?.preferences?.font_size) { setUiFontSize(data.preferences.font_size); applyUiFont(); }
      state.report = null; state.dashboard = null; state.loaded = {}; state.sales = [];
      await loadData();
      render();
      toast(setupText('تمت استعادة النسخة الاحتياطية بنجاح.', 'Backup restored successfully.'));
    });
  });
  document.getElementById('backup-btn')?.addEventListener('click', async () => {
    const button = document.getElementById('backup-btn');
    button.disabled = true;
    try {
      const data = await api('GET', '/api/backup');
      data.preferences = { ...(data.preferences || {}), font_size: uiFontSize() };
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      downloadBlob(blob, `sns-backup-${todayStr()}.json`);
      backupDone();
      const last = document.getElementById('backup-last');
      if (last) last.textContent = backupStatusText();
      toast(setupText('تم إنشاء نسختك الاحتياطية بنجاح.', 'Your backup was created successfully.'));
    } catch {
      toast(setupText('تعذر إكمال نسختك الاحتياطية. مبيعاتك الحالية محفوظة. تأكد من توفر مساحة كافية وحاول مرة أخرى.', "We couldn't complete your backup. Your current sales are still saved. Check that you have enough storage space and try again."), true);
    }
    button.disabled = false;
  });
  previewReceipt();
  loadZatca();
  // Live preview refresh as design fields change
  for (const id of ['rc-har', 'rc-hen', 'rc-far', 'rc-fen', 'rc-width', 'rc-font', 'rc-lang', 'rc-logo', 'rc-hijri', 'rc-vat'])
    document.getElementById(id)?.addEventListener('input', () => {
      const r = { ...(state.settings.receipt || {}) };
      r.header_ar = document.getElementById('rc-har').value;
      r.header_en = document.getElementById('rc-hen').value;
      r.footer_ar = document.getElementById('rc-far').value;
      r.footer_en = document.getElementById('rc-fen').value;
      r.width = document.getElementById('rc-width').value;
      r.font = document.getElementById('rc-font').value;
      r.lang = document.getElementById('rc-lang').value;
      r.show_logo = document.getElementById('rc-logo').checked;
      r.show_hijri = document.getElementById('rc-hijri').checked;
      r.show_vat_lines = document.getElementById('rc-vat').checked;
      state.settings = { ...state.settings, receipt: r };
      previewReceipt();
    });
  wireConnector();
}
function wireConnector() {
  const roleEl = document.getElementById('connector-role');
  const statusEl = document.getElementById('connector-status');
  if (!roleEl) return;
  const secretEl = document.getElementById('connector-secret');
  (async () => {
    try {
      const res = await api('GET', '/local-connector/status');
      if (statusEl) statusEl.textContent = `Status: ${res.role || 'off'} | peers: ${(res.peers || []).length}`;
      if (secretEl && res.secret) secretEl.value = res.secret;
    } catch {}
  })();
  document.getElementById('connector-gen')?.addEventListener('click', () => {
    if (!secretEl) return;
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    secretEl.value = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
  });
  document.getElementById('connector-save')?.addEventListener('click', async () => {
    try {
      const role = roleEl.value;
      await api('POST', '/local-connector/config', { enabled: role !== 'off', role, secret: secretEl ? secretEl.value.trim() : '' });
      toast(t('saved'));
      const res = await api('GET', '/local-connector/status');
      if (statusEl) statusEl.textContent = `Status: ${res.role || 'off'} | peers: ${(res.peers || []).length}`;
      if (secretEl && res.secret) secretEl.value = res.secret;
    } catch (e) { toast(e.message || 'error', true); }
  });
}
function settingsError(e) {
  const err = document.getElementById('set-err');
  if (err) { err.textContent = e.message; err.hidden = false; }
}
function storeError(e) {
  const err = document.getElementById('store-err');
  if (err) { err.textContent = e.message; err.hidden = false; }
}

// ---------- ZATCA onboarding ----------
async function loadZatca() {
  if (!state.features?.includes('zatca')) return;
  const body = document.getElementById('zatca-body');
  if (!body) return;
  try {
    const res = await api('GET', '/api/zatca');
    state.zatca = res.zatca;
  } catch { state.zatca = null; }
  renderZatcaCard();
}
function zatcaErr(e) {
  const err = document.getElementById('zatca-err');
  if (err) { err.textContent = e.message || String(e); err.hidden = false; }
}
function renderZatcaCard() {
  const body = document.getElementById('zatca-body');
  if (!body) return;
  const z = state.zatca || { step: 'idle', env: 'sandbox' };
  const steps = { idle: 1, prepared: 2, ccsid: 3, checked: 4, active: 5 };
  const step = steps[z.step] || 1;
  const busy = state.zatcaBusy;
  const envOpts = [['sandbox', t('zatca_env_sandbox')], ['simulation', t('zatca_env_simulation')], ['production', t('zatca_env_production')]]
    .map(([v, l]) => `<option value="${v}" ${z.env === v ? 'selected' : ''}>${esc(l)}</option>`).join('');
  // visual step tracker: 1 prepare, 2 pair with OTP, 3 sample checks, 4 go live
  const labels = [t('zatca_s1'), t('zatca_s2'), t('zatca_s3'), t('zatca_s4')];
  let html = `<div class="row" style="gap:6px;flex-wrap:wrap;margin:4px 0 12px">${labels.map((l, i) => {
    const n = i + 1;
    const done = step >= n + 1;
    const cur = step === n && !done;
    return `<span style="flex:1;min-width:110px;text-align:center;padding:6px 4px;border-radius:8px;font-size:12px;${done ? 'background:#1d3a2a;color:#7ee2a8' : cur ? 'background:#caa64a22;color:#e8c875;border:1px solid #caa64a55' : 'background:#8882;color:#aaa'}">${done ? '✓ ' : ''}${n}. ${esc(l)}</span>`;
  }).join('')}</div>`;
  if (z.env === 'sandbox' && state.settings.seller?.vat !== '399999999900003')
    html += `<p class="err">${t('zatca_sandbox_vat')}</p>`;
  if (z.step === 'idle' || z.step === 'prepared') {
    const egs = z.egs || {};
    html += `
      <label class="field"><span>${t('zatca_unit')}</span><input id="zt-unit" dir="ltr" value="${esc(egs.commonName || 'SNS-POS')}"></label>
      <label class="field"><span>${t('zatca_branch')}</span><input id="zt-branch" value="${esc(egs.orgUnit || state.settings.seller?.name || '')}"></label>
      <label class="field"><span>${t('zatca_location')}</span><input id="zt-location" value="${esc(egs.location || state.settings.seller?.address || '')}"></label>
      <label class="field"><span>${t('zatca_industry')}</span><input id="zt-industry" value="${esc(egs.industry || 'Coffee shop')}"></label>
      <details style="margin:6px 0"><summary style="font-size:12px;color:#aaa">${t('zatca_advanced')}</summary>
        <label class="field"><span>${t('zatca_env')}</span><select id="zt-env">${envOpts}</select></label>
        <label class="field"><span>${t('zatca_serial')}</span><input id="zt-serial" dir="ltr" value="${esc(egs.serial || `1-SNSPOS|2-1.0|3-${(crypto.randomUUID().slice(0, 8))}`)}" placeholder="1-SNSPOS|2-1.0|3-xxxxxxxx"></label>
      </details>
      <button class="btn" id="zt-prepare" ${busy ? 'disabled' : ''}>${z.step === 'prepared' ? t('zatca_prepared') + ' ✓: ' + t('zatca_prepare') : t('zatca_prepare')}</button>`;
  }
  if (z.step === 'prepared')
    html += `
      <hr style="margin:14px 0">
      <label class="field"><span>${t('zatca_otp')}</span><input id="zt-otp" dir="ltr" inputmode="numeric" placeholder="123345" autocomplete="one-time-code"></label>
      <p class="muted" style="font-size:12px">${esc(z.envOtpHint || t('zatca_otp_hint'))}</p>
      <button class="btn" id="zt-onboard" ${busy ? 'disabled' : ''}>${t('zatca_onboard')}</button>`;
  if (z.step === 'ccsid')
    html += `
      <p class="ok">✓ ${t('zatca_csid_ok')}</p>
      <button class="btn" id="zt-checks" ${busy ? 'disabled' : ''}>${t('zatca_checks')}</button>`;
  if (z.step === 'checked')
    html += `
      <p class="ok">✓ ${t('zatca_checked_ok')}</p>
      <p class="muted" style="font-size:12px">${t('zatca_prod_hint')}</p>
      <button class="btn" id="zt-production" ${busy ? 'disabled' : ''}>${t('zatca_prod')}</button>`;
  if (z.step === 'active')
    html += `
      <p class="ok">✓ ${t('zatca_active')}</p>
      <p class="muted">${t('zatca_icv')}: ${z.icv || 0}${z.pcsid?.notAfter ? ': ' + t('zatca_cert_exp') + ': ' + esc(z.pcsid.notAfter.slice(0, 10)) : ''}</p>
      <p class="muted">${t('zatca_pending')}: ${z.pending || 0}</p>
      ${(z.pending || 0) > 0 ? `<button class="btn" id="zt-retry" ${busy ? 'disabled' : ''}>${t('zatca_retry')}</button>` : ''}`;
  if (Array.isArray(z.compliance) && z.compliance.length)
    html += `<details style="margin-top:8px"><summary>${t('zatca_checks')}</summary>${
      z.compliance.map((c) => `<p class="${c.ok ? 'ok' : 'err'}" style="font-size:12px">${c.ok ? '✓' : '✗'} ${esc(c.label)}: ${esc(c.status)}${(c.messages || []).length ? '<br>' + esc(c.messages.join(' · ')).slice(0, 400) : ''}</p>`).join('')
    }</details>`;
  body.innerHTML = html;
  wireZatca();
}
async function zatcaAction(fn) {
  const err = document.getElementById('zatca-err');
  if (err) err.hidden = true;
  state.zatcaBusy = true;
  renderZatcaCard();
  try { await fn(); }
  catch (e) { zatcaErr(e); }
  finally { state.zatcaBusy = false; renderZatcaCard(); }
}
function wireZatca() {
  // capture input values BEFORE zatcaAction re-renders the card (the
  // re-render would wipe the OTP / form fields the handler still needs).
  document.getElementById('zt-prepare')?.addEventListener('click', () => {
    const form = {
      env: document.getElementById('zt-env')?.value || 'sandbox',
      serial: document.getElementById('zt-serial')?.value.trim(),
      commonName: document.getElementById('zt-unit')?.value.trim(),
      orgUnit: document.getElementById('zt-branch')?.value.trim(),
      location: document.getElementById('zt-location')?.value.trim(),
      industry: document.getElementById('zt-industry')?.value.trim(),
    };
    zatcaAction(async () => {
      const res = await api('PUT', '/api/zatca', {
        env: form.env,
        egs: { ...form, vat: state.settings.seller?.vat },
      });
      state.zatca = res.zatca;
    });
  });
  document.getElementById('zt-onboard')?.addEventListener('click', () => {
    const otp = document.getElementById('zt-otp')?.value.trim() || '';
    zatcaAction(async () => {
      const res = await api('POST', '/api/zatca/onboard', { otp });
      if (res.ok === false) throw new Error(res.error || 'Rejected');
      state.zatca = res.zatca;
    });
  });
  document.getElementById('zt-checks')?.addEventListener('click', () => zatcaAction(async () => {
    const res = await api('POST', '/api/zatca/compliance-checks');
    state.zatca = res.zatca;
  }));
  document.getElementById('zt-production')?.addEventListener('click', () => zatcaAction(async () => {
    const res = await api('POST', '/api/zatca/production');
    if (res.ok === false) throw new Error(res.error || 'Rejected');
    state.zatca = res.zatca;
  }));
  document.getElementById('zt-retry')?.addEventListener('click', () => zatcaAction(async () => {
    await api('POST', '/api/zatca/queue');
    await loadZatca();
  }));
}

// ---------- shared management helpers ----------
const PAY_LABELS = {
  ar: { cash: 'نقداً', card: 'بطاقة', mada: 'مدى', transfer: 'تحويل بنكي', credit: 'آجل', split: 'دفع مقسم', other: 'أخرى', account: 'على الحساب' },
  en: { cash: 'Cash', card: 'Card', mada: 'Mada', transfer: 'Bank transfer', credit: 'On account', split: 'Split', other: 'Other', account: 'On account' },
  bn: { cash: 'নগদ', card: 'কার্ড', mada: 'Mada', transfer: 'ব্যাংক ট্রান্সফার', credit: 'বাকিতে', split: 'বিভক্ত পেমেন্ট', other: 'অন্যান্য', account: 'হিসাবে' },
  ur: { cash: 'نقد', card: 'کارڈ', mada: 'Mada', transfer: 'بینک ٹرانسفر', credit: 'ادھار', split: 'تقسیم شدہ', other: 'دیگر', account: 'اکاؤنٹ' },
};
const payName = (method, lang = state.lang) => (PAY_LABELS[lang] || PAY_LABELS.en)[method] || String(method || '');
const can = (perm) => !state.user?.permissions || state.user.permissions.includes(perm);
const todayMs = () => [dayStart(todayStr()), dayEnd(todayStr())];

function toast(message, bad) {
  const el = document.createElement('div');
  el.className = `toast${bad ? ' bad' : ''}`;
  el.textContent = message;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function closeModal() { $modal.innerHTML = ''; }
// Deleting or resetting never happens directly: the user files a request and the administrator decides.
function requestApproval(kind, targetId, label) {
  openModal(`<h2>${t('req_title')}</h2>
    <p>${esc(label)}</p>
    <p class="muted" style="font-size:13px">${t('req_body')}</p>
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="rq-submit">${t('req_submit')}</button>
      <button class="btn line" id="rq-cancel">${t('cancel')}</button>
    </div>`);
  document.getElementById('rq-cancel').addEventListener('click', closeModal);
  document.getElementById('rq-submit').addEventListener('click', async () => {
    try {
      await api('POST', '/api/requests', { kind, target_id: targetId, label });
      closeModal(); toast(t('req_sent'));
    } catch (e) { toast(e.message, true); }
  });
}
function openModal(html, extraClass = '') {
  $modal.innerHTML = `<div class="modal-back"><div class="modal ${extraClass}">${html}</div></div>`;
  const back = $modal.querySelector('.modal-back');
  back.addEventListener('click', (e) => { if (e.target === back) closeModal(); });
}
function modalError(id, e) {
  const box = document.getElementById(id);
  if (!box) return toast(e.message, true);
  box.textContent = e.message;
  box.hidden = false;
}
function pageHead(title, actions = '') {
  return `<div class="page-head"><h1>${esc(title)}</h1><div class="row">${actions}</div></div>`;
}
function methodOptions(selected) {
  return ['cash', 'card', 'mada', 'transfer'].map((m) =>
    `<option value="${m}"${m === selected ? ' selected' : ''}>${payName(m)}</option>`).join('');
}
function branchOptions(selected) {
  return state.branches.map((b) => `<option value="${b.id}"${b.id === Number(selected) ? ' selected' : ''}>${esc(b.name)}</option>`).join('');
}
function emptyRow(cols) {
  return `<tr><td colspan="${cols}" class="muted" style="text-align:center;padding:26px">${t('no_data')}</td></tr>`;
}
function when(ts) {
  // fmtTime already includes the short date and time. Adding a date again
  // printed values like "27/12/2026 27/12/2026, 23:46".
  return ts ? fmtTime(ts) : '';
}

// ---------- dashboard ----------
async function loadDashboard() {
  const [from, to] = [dayStart(state.range.from), dayEnd(state.range.to)];
  // A store with the admin offline switch builds the dashboard from its small
  // daily rows, so it needs no dashboard call and works without internet.
  if (state.onlineReadOnly && onlineOpt('offline_cache')) {
    if (!state.cloudSummaries) await loadCloudSummaries();
    state.dashboard = cloudDashboardFromRows(state.cloudSummaries || [], from, to);
    return;
  }
  const q = `?branch=${state.branchId}&from=${from}&to=${to}`;
  state.dashboard = await api('GET', `/api/dashboard${q}`);
}

function refundBreakdown(totals) {
  const parts = [];
  if (totals.refundsCash) parts.push(`${t('cash_t')} ${money(totals.refundsCash)}`);
  if (totals.refundsCard) parts.push(`${t('card_t')} ${money(totals.refundsCard)}`);
  if (totals.refundsAccount) parts.push(`${t('refund_account')} ${money(totals.refundsAccount)}`);
  return parts.join(', ');
}
// Dashboard tiles open the detailed page behind them (tap targets for phones).
const GO_FEATURE = { dashboard: 'dashboard', reports: 'dashboard', sales: 'sales', customers: 'sales', expenses: 'sales', cash: 'sales', inventory: 'inventory' };
function canOpenView(view) { return !state.features || state.features.includes(GO_FEATURE[view]); }
function goAttr(view, extra = '') {
  return canOpenView(view) ? ` data-go="${view}" ${extra} role="link" tabindex="0"` : '';
}
function goTo(el) {
  const view = el.dataset.go;
  if (!canOpenView(view)) return;
  if (el.dataset.report) { state.reportKind = el.dataset.report; state.reportRows = null; state.reportRange = { ...state.range }; }
  if (el.dataset.day && view === 'sales') { state.range = { from: el.dataset.day, to: el.dataset.day }; state.loaded.sales = false; }
  state.view = view;
  render();
}
function viewDashboard() {
  const d = state.dashboard;
  if (!d) return `<div class="card muted">${t('loading') || '...'}</div>`;
  const T2 = d.totals;
  const kpi = (label, value, sub = '', go = '') => `<div class="stat${go ? ' tap' : ''}"${go}><div class="k">${esc(label)}</div><div class="v">${value}</div>${sub ? `<div class="k">${sub}</div>` : ''}</div>`;
  const max = Math.max(1, ...d.days.map((x) => x.total));
  const weekTotal = d.days.reduce((sum, x) => sum + x.total, 0);
  const weekAvg = d.days.length ? Math.round(weekTotal / d.days.length) : 0;
  const bars = d.days.map((x, i) => `<div class="bar-col${i === d.days.length - 1 ? ' today' : ''}"${goAttr('sales', `data-day="${esc(x.date)}"`)} title="${esc(x.date)} · ${signedMoney(x.total)}">
      <em>${x.total ? money(Math.abs(x.total)) : ''}</em>
      <div class="bar" style="height:${Math.max(3, Math.round((Math.max(0, x.total) / max) * 100))}%"></div>
      <span>${esc(String(x.date || '').slice(5))}</span></div>`).join('');
  const sessionCard = d.session
    ? `<div class="stat"><div class="k">${t('register_status')}</div><div class="v" style="font-size:16px">${t('session_open')} · ${esc(d.session.register || '')}</div>
        <div class="k">${t('expected_cash')}: ${sar(d.session.expectedCash ?? 0)}</div></div>`
    : `<div class="stat"><div class="k">${t('register_status')}</div><div class="v" style="font-size:16px">${t('session_closed')}</div>
        <button class="btn sm" id="dash-open-reg">${t('open_register')}</button></div>`;
  return `
    ${pageHead(t('dashboard'), `
      <input type="date" id="dash-from" value="${esc(state.range.from)}">
      <input type="date" id="dash-to" value="${esc(state.range.to)}">
      <button class="btn line sm" id="dash-apply">${t('apply') || t('show')}</button>`) }
    ${can('reports.view') ? smart().dashboardCard() : ''}
    <div class="stats">
      ${kpi(t('today_sales'), signedSar(T2.netSales ?? T2.total), `${T2.count} ${t('transactions')}`, goAttr('sales'))}
      ${kpi(t('gross_sales'), signedSar(T2.grossNet ?? T2.total), '', goAttr('sales'))}
      ${kpi(t('net_profit'), signedSar(T2.profit), T2.returns ? `${t('refunded_t')} ${sar(T2.returns)}` : '', goAttr('reports', 'data-report="profit"'))}
      ${kpi(t('returns_t'), sar(T2.returns), [T2.returnCount || 0, refundBreakdown(T2)].filter(Boolean).join(' · '), goAttr('reports', 'data-report="returns"'))}
      ${kpi(t('expenses_t'), sar(T2.expenses), '', goAttr('expenses'))}
      ${kpi(t('cash_t'), signedSar(T2.cash), T2.refundsCash ? `${t('refunded_t')} ${sar(T2.refundsCash)}` : '', goAttr('cash'))}
      ${kpi(t('card_t'), signedSar(T2.card), T2.refundsCard ? `${t('refunded_t')} ${sar(T2.refundsCard)}` : '', goAttr('reports', 'data-report="payments"'))}
      ${kpi(t('outstanding'), sar(d.customerBalance), '', goAttr('customers'))}
      ${sessionCard}
    </div>
    <div class="dash-grid">
      <section class="card tap"${goAttr('sales')}>
        <h2>${t('recent')}</h2>
        <table class="list"><thead><tr><th>${t('number')}</th><th>${t('time')}</th><th>${t('total')}</th><th>${t('payment')}</th></tr></thead><tbody>
        ${d.recent.length ? d.recent.map((s) => `<tr><td>${esc(s.number)}</td><td>${fmtTime(s.ts)}</td><td>${sar(s.total)}</td><td>${payName(s.payment)}</td></tr>`).join('') : emptyRow(4)}
        </tbody></table>
      </section>
      <section class="card">
        <h2>${t('sales')} · 7</h2>
        <div class="week-sum"><div><span>${t('total')}</span><b>${signedSar(weekTotal)}</b></div><div><span>${state.lang === 'ar' ? 'المتوسط اليومي' : state.lang === 'bn' ? 'দৈনিক গড়' : state.lang === 'ur' ? 'روزانہ اوسط' : 'Daily average'}</span><b>${signedSar(weekAvg)}</b></div></div>
        <div class="bars">${bars}</div>
      </section>
      <section class="card tap"${goAttr('reports', 'data-report="products"')}>
        <h2>${t('top_products') || t('products')}</h2>
        <table class="list"><thead><tr><th>${t('product')}</th><th>${t('qty')}</th><th>${t('total')}</th></tr></thead><tbody>
        ${d.top.length ? d.top.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.qty}</td><td>${sar(p.total)}</td></tr>`).join('') : emptyRow(3)}
        </tbody></table>
      </section>
      <section class="card tap"${goAttr('inventory')}>
        <h2>${t('low_stock_items')}</h2>
        <table class="list"><thead><tr><th>${t('product')}</th><th>${t('stock')}</th></tr></thead><tbody>
        ${d.lowStock.length ? d.lowStock.map((p) => `<tr><td>${esc(state.lang === 'ar' ? p.name_ar : p.name_en)}</td><td>${p.stock}</td></tr>`).join('') : emptyRow(2)}
        </tbody></table>
      </section>
    </div>`;
}

// ---------- online read-only view for stores that run on the Windows app ----------
const CLOUD_TZ = 3 * 3600_000, CLOUD_DAY = 86_400_000;
function onlineOpt(key) {
  if (!state.onlineReadOnly) return true;
  const o = state.onlineOptions;
  if (!o) return ['totals', 'sales_table', 'reports', 'employees'].includes(key);
  return o[key] !== false;
}
function cloudScope() {
  return (location.pathname.match(/^\/s\/([a-z0-9-]+)/) || [])[1] || 'sns';
}
// On-device copy of the synced daily summary rows. The cache is a copy only:
// it never changes server data. Every save is one transaction that writes the
// changed days and the sync marker together, so a day is never half-written.
const CLOUD_CACHE_DB = 'sns-online-cache-v1';
function openCloudDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no-idb')); return; }
    let rq;
    try { rq = indexedDB.open(CLOUD_CACHE_DB, 1); } catch (e) { reject(e); return; }
    rq.onupgradeneeded = () => {
      const db = rq.result;
      if (!db.objectStoreNames.contains('days')) db.createObjectStore('days', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' });
    };
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error || new Error('idb'));
    rq.onblocked = () => reject(new Error('idb-blocked'));
  });
}
function idbAll(db, store) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const rq = tx.objectStore(store).getAll();
    rq.onsuccess = () => resolve(rq.result || []);
    rq.onerror = () => reject(rq.error || new Error('idb'));
  });
}
function idbSaveDays(db, scope, rows, lastSync, optKey) {
  return new Promise((resolve, reject) => {
    let tx;
    try { tx = db.transaction(['days', 'meta'], 'readwrite'); } catch (e) { reject(e); return; }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('idb'));
    tx.onabort = () => reject(tx.error || new Error('idb'));
    const days = tx.objectStore('days');
    for (const r of rows) days.put({ ...r, id: `${scope}|${r.day}`, scope });
    if (lastSync || optKey !== undefined) {
      const meta = tx.objectStore('meta');
      const rq = meta.get(scope);
      rq.onsuccess = () => {
        const prev = rq.result || {};
        const next = { id: scope, lastSync: Math.max(Number(prev.lastSync) || 0, Number(lastSync) || 0) };
        const key = optKey !== undefined ? optKey : prev.optKey;
        if (key !== undefined) next.optKey = key;
        meta.put(next);
      };
    }
  });
}
// Remove every saved day row of one store (used when the user signs out).
function clearCloudCache(scope) {
  return openCloudDb().then((db) => new Promise((resolve) => {
    const done = () => { try { db.close(); } catch { /* ignore */ } resolve(); };
    let tx;
    try { tx = db.transaction(['days', 'meta'], 'readwrite'); } catch { done(); return; }
    tx.oncomplete = done; tx.onerror = done; tx.onabort = done;
    const rq = tx.objectStore('days').openCursor();
    rq.onsuccess = () => {
      const cur = rq.result;
      if (!cur) return;
      if (cur.value && cur.value.scope === scope) cur.delete();
      cur.continue();
    };
    tx.objectStore('meta').delete(scope);
  })).catch(() => {});
}
// Fields each switch may show, matching the server list. A row from an older
// saved copy is cut to the same fields, so a section that is off stays hidden.
const CLOUD_ROW_FIELDS = {
  totals: ['currency', 'sales_count', 'gross', 'discount', 'net', 'vat', 'total', 'cash', 'card', 'other', 'refunds', 'returns_count', 'expenses', 'items_sold'],
  sales_table: ['currency', 'sales_count', 'gross', 'discount', 'net', 'vat', 'total', 'cash', 'card', 'other', 'refunds', 'returns_count', 'expenses', 'items_sold', 'avg_sale'],
  reports: ['currency', 'sales_count', 'gross', 'discount', 'net', 'vat', 'total', 'cash', 'card', 'other', 'refunds', 'returns_count', 'expenses', 'items_sold', 'avg_sale'],
  smart: ['currency', 'sales_count', 'total', 'refunds'],
};
function cleanCloudRow(r) {
  if (!r || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.day || ''))) return null;
  const out = { day: r.day };
  if (r.updatedAt !== undefined) out.updatedAt = r.updatedAt;
  const keep = new Set();
  for (const key of Object.keys(CLOUD_ROW_FIELDS)) if (onlineOpt(key)) for (const f of CLOUD_ROW_FIELDS[key]) keep.add(f);
  for (const f of keep) if (r[f] !== undefined) out[f] = r[f];
  if (onlineOpt('smart') && Array.isArray(r.hours)) out.hours = r.hours;
  if (onlineOpt('employees') && Array.isArray(r.employees)) out.employees = r.employees;
  return out;
}
let cloudLoadPromise = null;
function loadCloudSummaries() {
  // One load at a time, so the dashboard and the table never double-fetch.
  if (cloudLoadPromise) return cloudLoadPromise;
  cloudLoadPromise = doLoadCloudSummaries().finally(() => { cloudLoadPromise = null; });
  return cloudLoadPromise;
}
async function doLoadCloudSummaries() {
  if (!(state.onlineReadOnly && onlineOpt('offline_cache'))) {
    const res = await api('GET', '/api/sync/summary');
    state.cloudSummaries = (Array.isArray(res.summaries) ? res.summaries : []).map(cleanCloudRow).filter(Boolean);
    state.cloudOffline = false;
    return;
  }
  const scope = cloudScope();
  const optKey = JSON.stringify(state.onlineOptions || null);
  let db = null, rawCached = [], meta = null;
  try {
    db = await openCloudDb();
    rawCached = (await idbAll(db, 'days')).filter((r) => r.scope === scope);
    meta = (await idbAll(db, 'meta')).find((m) => m.id === scope) || null;
  } catch { rawCached = []; meta = null; }
  const cached = rawCached.map(cleanCloudRow).filter(Boolean);
  // When an admin switch turns data off, write the cleaned rows now so the
  // hidden fields do not stay in the saved copy on this device.
  const stripCache = rawCached.some((raw) => {
    const clean = cleanCloudRow(raw);
    return clean && Object.keys(raw).some((k) => !['id', 'scope', 'day', 'updatedAt'].includes(k) && !(k in clean));
  });
  const optsChanged = !!meta && meta.optKey !== optKey;
  if (cached.length) {
    state.cloudSummaries = cached.sort((a, b) => String(a.day).localeCompare(String(b.day)));
    state.cloudOffline = true;
  }
  if (stripCache) {
    try { await idbSaveDays(db, scope, cached, 0, undefined); } catch { /* try again on the next load */ }
  }
  // A switch change needs the full list again, so fields turned back on return.
  const since = cached.length && meta && !optsChanged ? Math.max(0, Number(meta.lastSync) || 0) : 0;
  try {
    // Ask only for days that changed after the saved sync marker.
    const res = await api('GET', `/api/sync/summary${since ? `?since=${since}` : ''}`);
    const got = (Array.isArray(res.summaries) ? res.summaries : []).map(cleanCloudRow).filter(Boolean);
    const byDay = new Map((state.cloudSummaries || []).map((r) => [r.day, r]));
    let latest = since;
    for (const r of got) {
      byDay.set(r.day, r);
      latest = Math.max(latest, Number(r.updatedAt) || 0);
    }
    state.cloudSummaries = [...byDay.values()].sort((a, b) => String(a.day).localeCompare(String(b.day)));
    state.cloudOffline = false;
    // With 400 changed days the list is cut, so the next load continues from
    // the last changed day instead of skipping the rest.
    const marker = since && got.length >= 400 ? latest : Math.max(latest, Number(res.serverTime) || 0);
    try {
      if (!db) db = await openCloudDb();
      const rewrite = optsChanged || stripCache || !meta;
      if (got.length || rewrite || marker > (Number(meta?.lastSync) || 0))
        await idbSaveDays(db, scope, rewrite ? state.cloudSummaries : got, marker, optKey);
    } catch { /* keep the old copy; the next load tries again */ }
  } catch (e) {
    if (!cached.length) { state.cloudSummaries = []; throw e; }
    state.cloudOffline = true;
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}
function cloudDayOf(ts) { return new Date(Number(ts) + CLOUD_TZ).toISOString().slice(0, 10); }
function cloudEmployeesFromRows(rows) {
  const map = new Map();
  for (const r of rows) {
    for (const e of Array.isArray(r.employees) ? r.employees : []) {
      const name = String(e?.name || '').trim().slice(0, 80) || 'owner';
      const count = Math.round(Number(e.count) || 0), total = Math.round(Number(e.total) || 0), last = Number(e.last_ts) || 0;
      const row = map.get(name) || { name, count: 0, total: 0, last_ts: 0, days: [] };
      row.count += count; row.total += total; if (last > row.last_ts) row.last_ts = last;
      row.days.push({ day: r.day, count, total, last_ts: last });
      map.set(name, row);
    }
  }
  return [...map.values()].map((e) => ({
    ...e, avg_sale: e.count ? Math.round(e.total / e.count) : 0,
    days: e.days.sort((a, b) => (a.day < b.day ? 1 : -1)),
  })).sort((a, b) => b.total - a.total);
}
function cloudDashboardFromRows(list, from, to) {
  const showTotals = onlineOpt('totals');
  const fromDay = cloudDayOf(from), toDay = cloudDayOf(to);
  const byDay = new Map(list.map((r) => [r.day, r]));
  const rangeRows = list.filter((r) => r.day >= fromDay && r.day <= toDay);
  const totals = { count: 0, gross: 0, discount: 0, total: 0, net: 0, vat: 0, cash: 0, card: 0, other: 0,
    returns: 0, returnCount: 0, expenses: 0, itemsSold: 0 };
  for (const r of rangeRows) {
    totals.count += Number(r.sales_count) || 0;
    totals.gross += Number(r.gross) || 0;
    totals.discount += Number(r.discount) || 0;
    totals.total += Number(r.total) || 0;
    totals.net += Number(r.net) || 0;
    totals.vat += Number(r.vat) || 0;
    totals.cash += Number(r.cash) || 0;
    totals.card += Number(r.card) || 0;
    totals.other += Number(r.other) || 0;
    totals.returns += Number(r.refunds) || 0;
    totals.returnCount += Number(r.returns_count) || 0;
    totals.expenses += Number(r.expenses) || 0;
    totals.itemsSold += Number(r.items_sold) || 0;
  }
  totals.netSales = totals.total - totals.returns;
  totals.grossNet = totals.gross;
  const todayStart = Math.floor((Date.now() + CLOUD_TZ) / CLOUD_DAY) * CLOUD_DAY;
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const key = new Date(todayStart - i * CLOUD_DAY).toISOString().slice(0, 10);
    const row = byDay.get(key);
    days.push({ date: key, count: Number(row?.sales_count) || 0, total: (Number(row?.total) || 0) - (Number(row?.refunds) || 0),
      items: Number(row?.items_sold) || 0, expenses: Number(row?.expenses) || 0 });
  }
  const employees = onlineOpt('employees') ? cloudEmployeesFromRows(rangeRows) : [];
  return {
    from, to, cloud: true, totals: showTotals ? totals : {}, days: showTotals ? days : [], employees,
    byPayment: showTotals ? [['cash', totals.cash], ['card', totals.card], ['other', totals.other]]
      .filter(([, total]) => total > 0).map(([method, total]) => ({ method, count: 0, total })) : [],
  };
}
function cloudReportFromRows(kind, from, to) {
  const fromDay = cloudDayOf(from), toDay = cloudDayOf(to);
  const rows = (state.cloudSummaries || []).filter((r) => r.day >= fromDay && r.day <= toDay);
  const currency = String(state.settings?.store?.currency || 'SAR').slice(0, 12);
  const base = { kind, from, to, branch: '', currency };
  if (kind === 'sales_daily') {
    const out = rows.map((r) => ({
      day: r.day, count: Number(r.sales_count) || 0, sales: Number(r.total) || 0, refunds: Number(r.refunds) || 0,
      total: (Number(r.total) || 0) - (Number(r.refunds) || 0), net: Number(r.net) || 0,
      vat: Number(r.vat) || 0, discount: Number(r.discount) || 0, returns_count: Number(r.returns_count) || 0,
      expenses: Number(r.expenses) || 0, items_sold: Number(r.items_sold) || 0, avg_sale: Number(r.avg_sale) || 0,
    }));
    return { ...base, rows: out, total: out.reduce((sum, r) => sum + r.total, 0) };
  }
  if (kind === 'vat') {
    const out = rows.map((r) => ({
      day: r.day, sales: Number(r.total) || 0, refunds: Number(r.refunds) || 0,
      net: Number(r.net) || 0, vat: Number(r.vat) || 0, total: (Number(r.total) || 0) - (Number(r.refunds) || 0),
    }));
    return { ...base, rows: out, total: out.reduce((sum, r) => sum + r.total, 0) };
  }
  if (kind === 'payments') {
    const sum = (key) => rows.reduce((acc, r) => acc + (Number(r[key]) || 0), 0);
    const out = [['cash', sum('cash')], ['card', sum('card')], ['other', sum('other')]]
      .filter(([, total]) => total > 0).map(([method, total]) => ({ method, count: 0, sales: total, refunds: 0, total }));
    return { ...base, rows: out, total: out.reduce((sum, r) => sum + r.total, 0) };
  }
  return { ...base, rows: [], total: 0 };
}
function cloudSummaryRows() {
  return (state.cloudSummaries || []).filter((r) => r.day >= state.range.from && r.day <= state.range.to);
}
function cloudSalesTable(rows) {
  const sum = (key) => rows.reduce((acc, r) => acc + (Number(r[key]) || 0), 0);
  const body = rows.length ? rows.map((r) => `<tr class="cloud-day-row" data-cloud-day="${esc(r.day)}" role="link" tabindex="0" title="${setupText('اضغط لعرض تفاصيل اليوم', 'Click to preview this day')}">
      <td>${esc(r.day)}</td><td>${Number(r.sales_count) || 0}</td><td>${Number(r.items_sold) || 0}</td>
      <td>${money(r.avg_sale || 0)}</td>
      <td>${money(r.gross)}</td><td>${money(r.discount || 0)}</td><td>${money(r.net)}</td>
      <td>${money(r.vat)}</td><td>${money(r.total)}</td><td>${money(r.refunds || 0)}</td>
      <td>${Number(r.returns_count) || 0}</td><td>${money(r.expenses || 0)}</td>
      <td>${money(r.cash || 0)}</td><td>${money(r.card || 0)}</td><td>${money(r.other || 0)}</td>
    </tr>`).join('')
    : `<tr><td colspan="15" class="muted" style="text-align:center;padding:26px">${t('no_data')}</td></tr>`;
  const foot = rows.length ? `<tfoot><tr class="rep-total">
      <td><b>${esc(t('total'))}</b></td><td><b>${sum('sales_count')}</b></td><td><b>${sum('items_sold')}</b></td>
      <td><b>${money(sum('sales_count') ? sum('total') / sum('sales_count') : 0)}</b></td>
      <td><b>${money(sum('gross'))}</b></td><td><b>${money(sum('discount'))}</b></td><td><b>${money(sum('net'))}</b></td>
      <td><b>${money(sum('vat'))}</b></td><td><b>${money(sum('total'))}</b></td><td><b>${money(sum('refunds'))}</b></td>
      <td><b>${sum('returns_count')}</b></td><td><b>${money(sum('expenses'))}</b></td>
      <td><b>${money(sum('cash'))}</b></td><td><b>${money(sum('card'))}</b></td><td><b>${money(sum('other'))}</b></td>
    </tr></tfoot>` : '';
  return `<div style="overflow:auto"><table class="list">
    <thead><tr><th>${setupText('اليوم', 'Day')}</th><th>${t('sales_count')}</th><th>${setupText('القطع', 'Items')}</th>
      <th>${setupText('متوسط الفاتورة', 'Avg sale')}</th><th>${t('gross_t')}</th><th>${t('discount_l')}</th>
      <th>${t('net_t')}</th><th>${t('vat_t')}</th><th>${t('total')}</th><th>${t('returns_t')}</th>
      <th>${setupText('عدد المرتجعات', 'Returns #')}</th><th>${setupText('المصروفات', 'Expenses')}</th>
      <th>${t('cash')}</th><th>${t('card')}</th><th>${t('other')}</th></tr></thead>
    <tbody>${body}</tbody>${foot}</table></div>`;
}
function cloudDayPreview(day) {
  const r = (state.cloudSummaries || []).find((x) => x.day === day);
  if (!r) return;
  const L = setupText;
  const dash = '—';
  const has = (key) => r[key] !== null && r[key] !== undefined;
  const employees = Array.isArray(r.employees) && r.employees.length ? r.employees.map((e) => (typeof e === 'string' ? e : e?.name || 'owner')).join('، ') : dash;
  const row = (label, value) => `<div class="rep-kv"><span>${esc(label)}</span><b>${value}</b></div>`;
  openModal(`
    <h2>${L('ملخص اليوم', 'Daily sales preview')} · ${esc(r.day)}</h2>
    <div class="stats">
      <div class="stat"><div class="k">${t('sales_count')}</div><div class="v">${Number(r.sales_count) || 0}</div></div>
      <div class="stat"><div class="k">${L('فواتير نقدية', 'Cash transactions')}</div><div class="v">${has('cash_count') ? Number(r.cash_count) || 0 : dash}</div></div>
      <div class="stat"><div class="k">${L('فواتير بطاقة', 'Card transactions')}</div><div class="v">${has('card_count') ? Number(r.card_count) || 0 : dash}</div></div>
    </div>
    <div class="card" style="margin-top:10px">
      ${row(L('فواتير نقدية', 'Cash transactions'), has('cash_count') ? String(Number(r.cash_count) || 0) : dash)}
      ${row(L('فواتير بطاقة', 'Card transactions'), has('card_count') ? String(Number(r.card_count) || 0) : dash)}
      ${row(L('الموظفون', 'Employees'), esc(employees))}
      ${row(L('القطع', 'Items'), String(Number(r.items_sold) || 0))}
      ${row(t('total'), money(r.total || 0))}
      ${row(t('cash') + ' / ' + t('card'), `${money(r.cash || 0)} / ${money(r.card || 0)}`)}
      ${row(t('returns_t'), money(r.refunds || 0))}
    </div>
    <p class="muted" style="font-size:12px">${L('تظهر الأرقام الجديدة بعد إرسال ملخص جديد من تطبيق Windows.', 'New counts and names appear after the Windows app sends a new summary.')}</p>
    <div class="row" style="margin-top:12px"><button class="btn line grow" id="cloud-pv-close">${t('close')}</button></div>`);
  document.getElementById('cloud-pv-close')?.addEventListener('click', closeModal);
}
function wireCloudDayPreview() {
  $app.querySelectorAll('[data-cloud-day]').forEach((tr) => {
    const open = () => cloudDayPreview(tr.dataset.cloudDay);
    tr.addEventListener('click', open);
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
}
function cloudEmployeeCard(rows) {
  const emps = cloudEmployeesFromRows(rows);
  if (!emps.length) return '';
  const total = emps.reduce((sum, e) => sum + e.total, 0);
  const active = state.cloudEmployee || '';
  const detail = active ? emps.find((e) => e.name === active) : null;
  const rowsHtml = emps.map((e) => `<tr>
      <td><button class="ghost" data-cloud-emp="${esc(e.name)}" style="font-weight:700;padding:0">${esc(e.name)}</button></td>
      <td>${e.count}</td><td>${money(e.total)}</td><td>${money(e.avg_sale)}</td>
      <td>${total ? Math.round((e.total / total) * 100) : 0}%</td><td>${e.last_ts ? fmtTime(e.last_ts) : '-'}</td>
    </tr>`).join('');
  const detailHtml = detail ? `<div style="margin-top:12px">
      <h3 style="margin:0 0 6px">${setupText('مبيعات', 'Sales for')} ${esc(detail.name)}</h3>
      <table class="list"><thead><tr><th>${setupText('اليوم', 'Day')}</th><th>${t('sales_count')}</th><th>${t('total')}</th><th>${setupText('آخر فاتورة', 'Last sale')}</th></tr></thead><tbody>
        ${detail.days.slice(0, 31).map((d) => `<tr><td>${esc(d.day)}</td><td>${d.count}</td><td>${money(d.total)}</td><td>${d.last_ts ? fmtTime(d.last_ts) : '-'}</td></tr>`).join('')}
      </tbody></table></div>` : '';
  return `<section class="card" style="margin-top:12px">
      <h2>${setupText('أداء الموظفين', 'Employee performance')}</h2>
      <p class="muted" style="margin-top:0">${setupText('اضغط على الاسم لعرض مبيعات الموظف حسب اليوم.', 'Tap a name to see that employee’s sales by day.')}</p>
      <div style="overflow:auto"><table class="list">
        <thead><tr><th>${t('employee')}</th><th>${t('sales_count')}</th><th>${t('total')}</th><th>${setupText('متوسط الفاتورة', 'Avg sale')}</th><th>${setupText('النسبة', 'Share')}</th><th>${setupText('آخر فاتورة', 'Last sale')}</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table></div>${detailHtml}
    </section>`;
}
function wireCloudEmployeeClicks() {
  document.querySelectorAll('[data-cloud-emp]').forEach((b) => b.addEventListener('click', () => {
    state.cloudEmployee = state.cloudEmployee === b.dataset.cloudEmp ? '' : b.dataset.cloudEmp;
    render();
  }));
}
function viewCloudDashboard() {
  const L = setupText;
  const d = state.dashboard;
  const head = `${pageHead(t('dashboard'), `
      <input type="date" id="dash-from" value="${esc(state.range.from)}">
      <input type="date" id="dash-to" value="${esc(state.range.to)}">
      <button class="btn line sm" id="dash-apply">${t('apply') || t('show')}</button>`) }
    <div class="card" style="margin-bottom:12px"><p class="muted" style="margin:0">${L('هذه الصفحة للعرض فقط. يرسل تطبيق SnS PoS لـ Windows إجمالي المبيعات في نهاية كل يوم.', 'This page is for viewing only. The SnS PoS Windows app sends the sales totals at the end of each day.')}</p></div>`;
  if (!d) return `${head}<div class="card muted">${t('loading') || '...'}</div>`;
  const T2 = d.totals || {};
  const showTotals = onlineOpt('totals');
  const showTable = onlineOpt('sales_table');
  const showEmployees = onlineOpt('employees');
  const days = Array.isArray(d.days) ? d.days : [];
  const max = Math.max(1, ...days.map((x) => x.total));
  const weekTotal = days.reduce((sum, x) => sum + x.total, 0);
  const weekAvg = days.length ? Math.round(weekTotal / days.length) : 0;
  const bars = days.map((x, i) => `<div class="bar-col${i === days.length - 1 ? ' today' : ''}" title="${esc(x.date)} · ${signedMoney(x.total)}">
      <em>${x.total ? money(Math.abs(x.total)) : ''}</em>
      <div class="bar" style="height:${Math.max(3, Math.round((Math.max(0, x.total) / max) * 100))}%"></div>
      <span>${esc(String(x.date || '').slice(5))}</span></div>`).join('');
  const kpi = (label, value, sub = '') => `<div class="stat"><div class="k">${esc(label)}</div><div class="v">${value}</div>${sub ? `<div class="k">${sub}</div>` : ''}</div>`;
  const offlineNote = state.cloudOffline ? `<div class="card" style="margin-bottom:12px"><p class="muted" style="margin:0">${L('تعرض الصفحة نسخة محفوظة على هذا الجهاز. يتم التحديث تلقائياً عند توفر الإنترنت.', 'This page shows a saved copy on this device. It updates by itself when the internet is available.')}</p></div>` : '';
  const items = cloudSummaryRows();
  const stats = showTotals ? `<div class="stats">
      ${kpi(t('today_sales'), signedSar(T2.netSales ?? T2.total ?? 0), `${T2.count || 0} ${t('transactions')}`)}
      ${kpi(t('gross_sales'), signedSar(T2.grossNet ?? T2.gross ?? 0))}
      ${kpi(t('returns_t'), sar(T2.returns || 0))}
      ${kpi(t('cash_t'), signedSar(T2.cash || 0))}
      ${kpi(t('card_t'), signedSar(T2.card || 0))}
      ${kpi(t('vat_t'), sar(T2.vat || 0))}
      ${kpi(setupText('القطع المباعة', 'Items sold'), String(T2.itemsSold || 0), setupText('عدد المرتجعات', 'Return count') + ': ' + String(T2.returnCount || 0))}
      ${kpi(setupText('المصروفات', 'Expenses'), signedSar(T2.expenses || 0), setupText('صافي المبيعات', 'Net sales') + ': ' + signedSar(T2.netSales ?? T2.total ?? 0))}
    </div>` : '';
  const week = showTotals ? `<section class="card" style="margin-bottom:12px">
      <h2>${t('sales')} · 7</h2>
      <div class="week-sum"><div><span>${t('total')}</span><b>${signedSar(weekTotal)}</b></div><div><span>${state.lang === 'ar' ? 'المتوسط اليومي' : state.lang === 'bn' ? 'দৈনিক গড়' : state.lang === 'ur' ? 'روزانہ اوسط' : 'Daily average'}</span><b>${signedSar(weekAvg)}</b></div></div>
      <div class="bars">${bars}</div>
    </section>` : '';
  const table = showTable ? `<section class="card">
      <h2>${t('sales')}</h2>
      ${cloudSalesTable(items)}
    </section>` : '';
  return `${head}${offlineNote}${stats}${week}${table}${showEmployees ? cloudEmployeeCard(items) : ''}`;
}
function wireCloudDashboard() {
  if (!state.dashboard || !state.cloudSummaries) {
    Promise.all([loadDashboard(), loadCloudSummaries()]).then(() => render()).catch((e) => {
      toast(e.message, true); state.dashboard = state.dashboard || {}; state.cloudSummaries = state.cloudSummaries || []; render();
    });
    return;
  }
  wireCloudDayPreview();
  wireCloudEmployeeClicks();
  document.getElementById('dash-apply')?.addEventListener('click', async () => {
    state.range.from = document.getElementById('dash-from').value || todayStr();
    state.range.to = document.getElementById('dash-to').value || todayStr();
    state.dashboard = null;
    try { await Promise.all([loadDashboard(), loadCloudSummaries()]); } catch (e) { toast(e.message, true); }
    render();
  });
}
function viewCloudSales() {
  return `
  <div class="card">
    <h2>${t('sales')}</h2>
    <div class="row" style="margin-bottom:12px">
      <label class="field grow"><span>${t('from')}</span><input type="date" id="sale-from" value="${state.range.from}"></label>
      <label class="field grow"><span>${t('to')}</span><input type="date" id="sale-to" value="${state.range.to}"></label>
      <button class="btn" id="sale-apply" style="margin-top:18px">${t('apply')}</button>
    </div>
    ${cloudSalesTable(cloudSummaryRows())}
  </div>`;
}
function wireCloudSales() {
  if (!state.cloudSummaries) {
    loadCloudSummaries().then(() => render()).catch((e) => { state.cloudSummaries = []; toast(e.message, true); render(); });
    return;
  }
  wireCloudDayPreview();
  document.getElementById('sale-apply')?.addEventListener('click', () => {
    state.range.from = document.getElementById('sale-from').value || todayStr();
    state.range.to = document.getElementById('sale-to').value || todayStr();
    render();
  });
}
// Online Smart Center for Windows-app stores: a short summary made only from
// the daily rows, so it works from the device copy too.
function viewCloudSmart() {
  const L = setupText;
  const list = state.cloudSummaries || [];
  const todayStart = Math.floor((Date.now() + CLOUD_TZ) / CLOUD_DAY) * CLOUD_DAY;
  const fromDay = new Date(todayStart - 6 * CLOUD_DAY).toISOString().slice(0, 10);
  const toDay = new Date(todayStart).toISOString().slice(0, 10);
  const rows = list.filter((r) => r.day >= fromDay && r.day <= toDay);
  const days = rows.filter((r) => (Number(r.sales_count) || 0) > 0 || (Number(r.total) || 0) > 0);
  // Count from the rows, so Smart Center works even when dashboard totals are off.
  const count = rows.reduce((sum, r) => sum + (Number(r.sales_count) || 0), 0);
  const total = rows.reduce((sum, r) => sum + (Number(r.total) || 0), 0);
  const refunds = rows.reduce((sum, r) => sum + (Number(r.refunds) || 0), 0);
  const netOf = (r) => (Number(r.total) || 0) - (Number(r.refunds) || 0);
  const best = days.slice().sort((a, b) => netOf(b) - netOf(a))[0];
  const avgDay = days.length ? Math.round(days.reduce((sum, r) => sum + netOf(r), 0) / days.length) : 0;
  const showEmployees = onlineOpt('employees');
  const emps = showEmployees ? cloudEmployeesFromRows(rows) : [];
  const top = emps[0];
  const hourTotals = Array.from({ length: 24 }, () => 0);
  for (const r of rows) if (Array.isArray(r.hours) && r.hours.length === 24) for (let i = 0; i < 24; i++) hourTotals[i] += Number(r.hours[i]) || 0;
  const busyHour = hourTotals.some((v) => v > 0) ? hourTotals.indexOf(Math.max(...hourTotals)) : -1;
  const avgSale = count ? Math.round(total / count) : 0;
  const returnRate = total ? Math.round((refunds / total) * 1000) / 10 : 0;
  const card = (label, value, sub = '') => `<div class="stat"><div class="k">${esc(label)}</div><div class="v">${value}</div>${sub ? `<div class="k">${sub}</div>` : ''}</div>`;
  const offlineNote = state.cloudOffline ? `<div class="card" style="margin-bottom:12px"><p class="muted" style="margin:0">${L('تعرض الصفحة نسخة محفوظة على هذا الجهاز. يتم التحديث تلقائياً عند توفر الإنترنت.', 'This page shows a saved copy on this device. It updates by itself when the internet is available.')}</p></div>` : '';
  return `${pageHead(L('المركز الذكي', 'Smart Center'))}${offlineNote}
    <div class="stats">
      ${card(L('أفضل يوم', 'Best day'), best ? signedSar(netOf(best)) : '-', best ? esc(best.day) : '')}
      ${card(L('المتوسط اليومي', 'Daily average'), signedSar(avgDay))}
      ${card(L('متوسط الفاتورة', 'Avg sale'), sar(avgSale))}
      ${card(L('نسبة المرتجعات', 'Return rate'), `${returnRate}%`)}
      ${showEmployees ? card(L('أعلى موظف', 'Top employee'), top ? esc(top.name) : '-', top ? money(top.total) : '') : ''}
      ${card(L('أكثر ساعة', 'Busiest hour'), busyHour >= 0 ? `${String(busyHour).padStart(2, '0')}:00` : '-')}
    </div>
    ${showEmployees ? cloudEmployeeCard(rows) : ''}`;
}
function wireCloudSmart() {
  if (!state.cloudSummaries) {
    loadCloudSummaries().then(() => render()).catch((e) => { state.cloudSummaries = []; toast(e.message, true); render(); });
    return;
  }
  wireCloudEmployeeClicks();
}

function wireDashboard() {
  smart().wireDashboardCard();
  const load = async () => { await loadDashboard(); render(); };
  $app.querySelectorAll('[data-go]').forEach((el) => {
    el.addEventListener('click', (e) => { if (e.target.closest('button, a, input')) return; e.stopPropagation(); goTo(el); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goTo(el); } });
  });
  if (!state.dashboard) { load().catch((e) => toast(e.message, true)); return; }
  document.getElementById('dash-apply')?.addEventListener('click', async () => {
    state.range.from = document.getElementById('dash-from').value || todayStr();
    state.range.to = document.getElementById('dash-to').value || todayStr();
    state.dashboard = null; await load();
  });
  document.getElementById('dash-open-reg')?.addEventListener('click', async () => {
    try { await api('POST', '/api/cash/open', { opening: 0, register: 'main', branch_id: state.branchId });
      state.dashboard = null; await load(); toast(t('open_register'));
    } catch (e) { toast(e.message, true); }
  });
}

// ---------- customers and suppliers ----------
function partyForm(kind, row) {
  const c = row || { name: '', phone: '', email: '', address: '', tax_no: '', note: '', credit_limit: 0, active: 1 };
  const credit = kind === 'customers';
  openModal(`
    <h2>${row ? t('edit') : t(credit ? 'add_customer' : 'add_supplier')}</h2>
    <div class="err" id="party-err" hidden></div>
    <div class="row">
      <label class="field grow"><span class="req">${t('name')}</span><input id="pt-name" value="${esc(c.name)}"></label>
      <label class="field grow"><span>${t('phone')}</span><input id="pt-phone" dir="ltr" value="${esc(c.phone || '')}"></label>
    </div>
    <div class="row">
      <label class="field grow"><span>${t('email')}</span><input id="pt-email" dir="ltr" value="${esc(c.email || '')}"></label>
      <label class="field grow"><span>${t('tax_no')}</span><input id="pt-tax" dir="ltr" value="${esc(c.tax_no || '')}"></label>
    </div>
    <label class="field"><span>${t('address')}</span><input id="pt-address" value="${esc(c.address || '')}"></label>
    ${credit ? `<label class="field"><span>${t('credit_limit')}</span><input id="pt-credit" type="number" min="0" step="0.5" value="${c.credit_limit ? money(c.credit_limit) : ''}" ${(can('customers.balance') || can('products.manage')) ? '' : 'disabled'}></label>` : ''}
    <label class="field"><span>${t('notes')}</span><input id="pt-note" value="${esc(c.note || '')}"></label>
    ${row ? `<label class="row"><input type="checkbox" id="pt-active" ${c.active ? 'checked' : ''}> <span>${t('active')}</span></label>` : ''}
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="pt-save">${t('save')}</button>
      <button class="btn line" id="pt-cancel">${t('cancel')}</button>
    </div>`);
  document.getElementById('pt-cancel').addEventListener('click', closeModal);
  document.getElementById('pt-save').addEventListener('click', async () => {
    const body = {
      name: document.getElementById('pt-name').value.trim(),
      phone: document.getElementById('pt-phone').value.trim(),
      email: document.getElementById('pt-email').value.trim(),
      tax_no: document.getElementById('pt-tax').value.trim(),
      address: document.getElementById('pt-address').value.trim(),
      note: document.getElementById('pt-note').value.trim(),
    };
    if (credit) body.credit_limit = toHalalas(document.getElementById('pt-credit').value);
    if (row) body.active = document.getElementById('pt-active').checked;
    try {
      if (row) await api('PUT', `/api/${kind}/${row.id}`, body);
      else await api('POST', `/api/${kind}`, body);
      closeModal();
      state.loaded[kind] = false; render();
    } catch (e) { modalError('party-err', e); }
  });
}

async function partyStatement(kind, row) {
  try {
    const data = await api('GET', `/api/${kind}/${row.id}`);
    const docs = data.sales || data.purchases || [];
    openModal(`
      <h2>${esc(row.name)} · ${t('statement')}</h2>
      <div class="stats">
        <div class="stat"><div class="k">${t('balance')}</div><div class="v">${sar(row.balance || 0)}</div></div>
        <div class="stat"><div class="k">${t('phone')}</div><div class="v" style="font-size:15px">${esc(row.phone || '-')}</div></div>
      </div>
      <table class="list"><thead><tr><th>${t('number')}</th><th>${t('date')}</th><th>${t('total')}</th><th>${t('status')}</th></tr></thead><tbody>
      ${docs.length ? docs.map((s) => `<tr><td>${esc(s.number || s.id)}</td><td>${when(s.ts)}</td><td>${sar(s.total)}</td><td>${esc(s.status || '')}</td></tr>`).join('') : emptyRow(4)}
      </tbody></table>
      <div class="row" style="margin-top:14px"><button class="btn line grow" id="st-close">${t('close')}</button></div>`);
    document.getElementById('st-close').addEventListener('click', closeModal);
  } catch (e) { toast(e.message, true); }
}

function partyPayment(kind, row) {
  openModal(`
    <h2>${t('pay')} · ${esc(row.name)}</h2>
    <div class="err" id="pay-err" hidden></div>
    <div class="stat" style="margin-bottom:12px"><div class="k">${t('balance')}</div><div class="v">${sar(row.balance || 0)}</div></div>
    <div class="row">
      <label class="field grow"><span class="req">${t('amount')}</span><input id="pay-amount" type="number" min="0" step="0.5"></label>
      <label class="field grow"><span>${t('method')}</span><select id="pay-method">${methodOptions('cash')}</select></label>
    </div>
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="pay-save">${t('save')}</button>
      <button class="btn line" id="pay-cancel">${t('cancel')}</button>
    </div>`);
  document.getElementById('pay-cancel').addEventListener('click', closeModal);
  document.getElementById('pay-save').addEventListener('click', async () => {
    try {
      await api('POST', `/api/${kind}/${row.id}/payments`, {
        amount: toHalalas(document.getElementById('pay-amount').value),
        method: document.getElementById('pay-method').value,
        branch_id: state.branchId,
      });
      closeModal(); await loadData(); state.loaded[kind] = false; render(); toast(t('pay'));
    } catch (e) { modalError('pay-err', e); }
  });
}

function partyView(kind) {
  const credit = kind === 'customers';
  const rows = state[kind] || [];
  const q = state.partyQuery || '';
  const list = rows.filter((r) => !q || `${r.name} ${r.phone || ''}`.toLowerCase().includes(q.toLowerCase()));
  return `
    ${pageHead(t(kind), (credit ? true : can('purchases.manage'))
      ? `<button class="btn sm" id="party-add">${t(credit ? 'add_customer' : 'add_supplier')}</button>` : '')}
    <div class="card">
      <div class="row" style="margin-bottom:12px">
        <input class="grow" id="party-search" placeholder="${credit ? t('search_customer') : (state.lang === 'ar' ? 'ابحث عن مورد...' : 'Search suppliers...')}" value="${esc(q)}">
      </div>
      <table class="list">
        <thead><tr><th>${t('name')}</th><th>${t('phone')}</th><th>${t('balance')}</th>
        ${credit ? `<th>${t('credit_limit')}</th>` : ''}<th></th></tr></thead>
        <tbody>${list.length ? list.map((r) => {
          const archived = r.active ? '' : ` <span class="pill">${t('archive')}</span>`;
          return `<tr>
          <td>${esc(r.name)}${archived}</td>
          <td dir="ltr">${esc(r.phone || '')}</td>
          <td>${sar(r.balance || 0)}</td>
          ${credit ? `<td>${sar(r.credit_limit || 0)}</td>` : ''}
          <td class="row" style="justify-content:flex-end">
            <button class="btn line sm" data-st="${r.id}">${t('statement')}</button>
            ${can(credit ? 'customers.balance' : 'purchases.manage') ? `<button class="btn line sm" data-pay="${r.id}">${t('pay')}</button>` : ''}
            ${(credit ? (can('customers.balance') || can('products.manage')) : can('purchases.manage')) ? `<button class="btn line sm" data-edit="${r.id}">${t('edit')}</button>` : ''}
          </td></tr>`; }).join('') : emptyRow(credit ? 5 : 4)}</tbody>
      </table>
    </div>`;
}

function wireParty(kind) {
  const load = async () => {
    const res = await api('GET', `/api/${kind}`);
    state[kind] = res.customers || res.suppliers;
    state.loaded[kind] = true;
    render();
  };
  if (!state.loaded[kind]) { load().catch((e) => toast(e.message, true)); return; }
  const val = () => document.getElementById('party-search')?.value || '';
  document.getElementById('party-search')?.addEventListener('input', (e) => {
    state.partyQuery = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const box = document.getElementById('party-search');
    if (box) { box.focus(); box.setSelectionRange(pos, pos); }
  });
  document.getElementById('party-add')?.addEventListener('click', () => partyForm(kind));
  $app.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
    const row = state[kind].find((r) => r.id === Number(b.dataset.edit));
    partyForm(kind, row);
  }));
  $app.querySelectorAll('[data-st]').forEach((b) => b.addEventListener('click', () => {
    partyStatement(kind, state[kind].find((r) => r.id === Number(b.dataset.st)));
  }));
  $app.querySelectorAll('[data-pay]').forEach((b) => b.addEventListener('click', () => {
    partyPayment(kind, state[kind].find((r) => r.id === Number(b.dataset.pay)));
  }));
}

const viewCustomers = () => partyView('customers');
const viewSuppliers = () => partyView('suppliers');

// ---------- purchases ----------
async function loadPurchases() {
  const [res, sup] = await Promise.all([api('GET', `/api/purchases?limit=100&branch=${state.branchId}`), api('GET', '/api/suppliers')]);
  state.purchases = res.purchases;
  state.suppliers = sup.suppliers;
  state.loaded.purchases = true;
  state.loaded.suppliers = true;
}
const supplierName = (id) => state.suppliers.find((s) => s.id === id)?.name || '-';

function viewPurchases() {
  const rows = state.purchases || [];
  return `
    ${pageHead(t('purchases'), can('purchases.manage') ? `<button class="btn sm" id="pur-add">${t('add_purchase')}</button>` : '')}
    <div class="card"><table class="list">
      <thead><tr><th>${t('purchase_no')}</th><th>${t('supplier')}</th><th>${t('date')}</th><th>${t('total')}</th><th>${t('paid')}</th><th>${t('status')}</th><th></th></tr></thead>
      <tbody>${rows.length ? rows.map((p) => `<tr>
        <td>${esc(p.number)}</td><td>${esc(supplierName(p.supplier_id))}</td><td>${when(p.ts)}</td>
        <td>${sar(p.total)}</td><td>${sar(p.paid)}</td><td>${t(p.status)}</td>
        <td style="text-align:end"><button class="btn line sm" data-pur="${p.id}">${t('view')}</button></td>
      </tr>`).join('') : emptyRow(7)}</tbody>
    </table></div>`;
}

function wirePurchases() {
  if (!state.loaded.purchases) { loadPurchases().then(() => render()).catch((e) => toast(e.message, true)); return; }
  document.getElementById('pur-add')?.addEventListener('click', purchaseForm);
  $app.querySelectorAll('[data-pur]').forEach((b) => b.addEventListener('click', () => purchaseDetail(Number(b.dataset.pur))));
}

function purchaseForm() {
  const productOpts = state.products.map((p) => `<option value="${p.id}" data-cost="${p.cost}">${esc(p.name_en || p.name_ar)}</option>`).join('');
  const lineHtml = () => `<div class="row pur-line" style="align-items:flex-end;margin-bottom:8px">
      <label class="field grow"><span class="req">${t('product')}</span><select class="pl-product">${productOpts}</select></label>
      <label class="field" style="width:90px"><span class="req">${t('qty')}</span><input class="pl-qty" type="number" min="1" value="1"></label>
      <label class="field" style="width:110px"><span class="req">${t('cost')}</span><input class="pl-cost" type="number" min="0" step="0.5"></label>
      <button class="btn line sm pl-del" type="button">${t('remove')}</button>
    </div>`;
  openModal(`
    <h2>${t('add_purchase')}</h2>
    <div class="err" id="pur-err" hidden></div>
    <div class="row">
      <label class="field grow"><span class="req">${t('supplier')}</span><select id="pur-supplier">
        <option value="">-</option>${state.suppliers.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}
      </select></label>
      <label class="field grow"><span>${t('payment')}</span><select id="pur-method">${methodOptions('cash')}</select></label>
    </div>
    <div id="pur-lines">${lineHtml()}</div>
    <button class="btn line sm" id="pur-add-line" type="button">${t('add_line')}</button>
    <div class="row" style="margin-top:10px">
      <label class="field grow"><span>${t('discount')}</span><input id="pur-discount" type="number" min="0" step="0.5" value="0"></label>
      <label class="field grow"><span>${t('paid')}</span><input id="pur-paid" type="number" min="0" step="0.5" value="0"></label>
      <div class="stat grow"><div class="k">${t('total')}</div><div class="v" id="pur-total">0.00</div></div>
    </div>
    <label class="field"><span>${t('notes')}</span><input id="pur-note"></label>
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="pur-save">${t('save')}</button>
      <button class="btn line" id="pur-cancel">${t('cancel')}</button>
    </div>`);
  const linesBox = document.getElementById('pur-lines');
  const recalc = () => {
    let gross = 0;
    linesBox.querySelectorAll('.pur-line').forEach((row) => {
      const opt = row.querySelector('.pl-product').selectedOptions[0];
      const cost = row.querySelector('.pl-cost');
      if (!cost.value) cost.value = opt ? money(Number(opt.dataset.cost) || 0) : '0';
      gross += toHalalas(cost.value) * (Number(row.querySelector('.pl-qty').value) || 0);
    });
    const discount = toHalalas(document.getElementById('pur-discount').value);
    const net = Math.max(0, gross - discount);
    document.getElementById('pur-total').textContent = money(net + Math.round(net * 0.15));
  };
  const bindLine = (row) => {
    row.querySelector('.pl-product').addEventListener('change', (e) => {
      const cost = e.target.selectedOptions[0]?.dataset.cost;
      row.querySelector('.pl-cost').value = money(Number(cost) || 0);
      recalc();
    });
    row.querySelectorAll('input').forEach((i) => i.addEventListener('input', recalc));
    row.querySelector('.pl-del').addEventListener('click', () => { row.remove(); recalc(); });
    row.querySelector('.pl-product').dispatchEvent(new Event('change'));
  };
  linesBox.querySelectorAll('.pur-line').forEach(bindLine);
  document.getElementById('pur-add-line').addEventListener('click', () => {
    linesBox.insertAdjacentHTML('beforeend', lineHtml());
    bindLine(linesBox.lastElementChild);
  });
  document.getElementById('pur-discount').addEventListener('input', recalc);
  document.getElementById('pur-cancel').addEventListener('click', closeModal);
  document.getElementById('pur-save').addEventListener('click', async () => {
    const items = [...linesBox.querySelectorAll('.pur-line')].map((row) => ({
      product_id: Number(row.querySelector('.pl-product').value),
      qty: Number(row.querySelector('.pl-qty').value) || 1,
      cost: toHalalas(row.querySelector('.pl-cost').value),
    })).filter((l) => l.product_id && l.cost > 0);
    try {
      await api('POST', '/api/purchases', {
        supplier_id: Number(document.getElementById('pur-supplier').value) || null,
        payment: document.getElementById('pur-method').value,
        items,
        discount: toHalalas(document.getElementById('pur-discount').value),
        paid: toHalalas(document.getElementById('pur-paid').value),
        note: document.getElementById('pur-note').value.trim(),
        branch_id: state.branchId,
      });
      closeModal(); state.loaded.purchases = false; state.products = [];
      await loadData(); render(); toast(t('add_purchase'));
    } catch (e) { modalError('pur-err', e); }
  });
}

async function purchaseDetail(id) {
  try {
    const d = await api('GET', `/api/purchases/${id}`);
    const p = d.purchase;
    openModal(`
      <h2>${esc(p.number)} · ${esc(supplierName(p.supplier_id))}</h2>
      <div class="stats">
        <div class="stat"><div class="k">${t('total')}</div><div class="v">${sar(p.total)}</div></div>
        <div class="stat"><div class="k">${t('paid')}</div><div class="v">${sar(p.paid)}</div></div>
        <div class="stat"><div class="k">${t('status')}</div><div class="v" style="font-size:16px">${t(p.status)}</div></div>
      </div>
      <table class="list"><thead><tr><th>${t('product')}</th><th>${t('qty')}</th><th>${t('cost')}</th><th>${t('total')}</th></tr></thead><tbody>
      ${d.items.map((i) => `<tr><td>${esc(i.name)}</td><td>${i.qty}</td><td>${sar(i.cost)}</td><td>${sar(i.line_total)}</td></tr>`).join('')}
      </tbody></table>
      <div class="row" style="margin-top:14px">
        ${p.total > p.paid ? `<button class="btn grow" id="pur-pay">${t('pay')}</button>` : ''}
        <button class="btn line grow" id="pur-close">${t('close')}</button>
      </div>`);
    document.getElementById('pur-close').addEventListener('click', closeModal);
    document.getElementById('pur-pay')?.addEventListener('click', async () => {
      const amount = toHalalas(prompt(t('amount'), money(p.total - p.paid)) || '0');
      if (!amount) return;
      try { await api('POST', `/api/purchases/${id}/payments`, { amount, method: 'cash' });
        closeModal(); state.loaded.purchases = false; render(); toast(t('pay'));
      } catch (e) { toast(e.message, true); }
    });
  } catch (e) { toast(e.message, true); }
}

// ---------- expenses ----------
async function loadExpenses() {
  const res = await api('GET', `/api/expenses?from=${dayStart(state.range.from)}&to=${dayEnd(state.range.to)}&branch=${state.branchId}`);
  state.expenses = res.expenses;
  state.loaded.expenses = true;
}

function viewExpenses() {
  const rows = state.expenses || [];
  const total = rows.reduce((s, e) => s + e.amount, 0);
  return `
    ${pageHead(t('expenses'), can('expenses.manage') ? `<button class="btn sm" id="exp-add">${t('add_expense')}</button>` : '')}
    <div class="stats"><div class="stat"><div class="k">${t('expenses_t')}</div><div class="v">${sar(total)}</div></div></div>
    <div class="card"><table class="list">
      <thead><tr><th>${t('name')}</th><th>${t('category')}</th><th>${t('date')}</th><th>${t('payment')}</th><th>${t('amount')}</th><th></th></tr></thead>
      <tbody>${rows.length ? rows.map((e) => `<tr>
        <td>${esc(e.name)}</td><td>${esc(e.category || '')}</td><td>${when(e.ts)}</td><td>${payName(e.payment)}</td><td>${sar(e.amount)}</td>
        <td style="text-align:end">${can('expenses.manage') ? `<button class="btn line sm" data-exp-del="${e.id}">${t('del')}</button>` : ''}</td>
      </tr>`).join('') : emptyRow(6)}</tbody>
    </table></div>`;
}

function wireExpenses() {
  if (!state.loaded.expenses) { loadExpenses().then(() => render()).catch((e) => toast(e.message, true)); return; }
  document.getElementById('exp-add')?.addEventListener('click', expenseForm);
  $app.querySelectorAll('[data-exp-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(t('confirm_delete'))) return;
    try { await api('DELETE', `/api/expenses/${b.dataset.expDel}`); state.loaded.expenses = false; render(); }
    catch (e) { toast(e.message, true); }
  }));
}

function expenseForm() {
  openModal(`
    <h2>${t('add_expense')}</h2>
    <div class="err" id="exp-err" hidden></div>
    <div class="row">
      <label class="field grow"><span class="req">${t('name')}</span><input id="exp-name"></label>
      <label class="field grow"><span>${t('category')}</span><input id="exp-cat" placeholder="إيجار / كهرباء"></label>
    </div>
    <div class="row">
      <label class="field grow"><span class="req">${t('amount')}</span><input id="exp-amount" type="number" min="0" step="0.5"></label>
      <label class="field grow"><span>${t('payment')}</span><select id="exp-method">${methodOptions('cash')}</select></label>
    </div>
    <label class="field"><span>${t('notes')}</span><input id="exp-note"></label>
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="exp-save">${t('save')}</button>
      <button class="btn line" id="exp-cancel">${t('cancel')}</button>
    </div>`);
  document.getElementById('exp-cancel').addEventListener('click', closeModal);
  document.getElementById('exp-save').addEventListener('click', async () => {
    try {
      await api('POST', '/api/expenses', {
        name: document.getElementById('exp-name').value.trim(),
        category: document.getElementById('exp-cat').value.trim(),
        amount: toHalalas(document.getElementById('exp-amount').value),
        payment: document.getElementById('exp-method').value,
        note: document.getElementById('exp-note').value.trim(),
        branch_id: state.branchId,
      });
      closeModal(); state.loaded.expenses = false; render(); toast(t('add_expense'));
    } catch (e) { modalError('exp-err', e); }
  });
}

// ---------- cash register ----------
async function loadCash() {
  state.cash = await api('GET', `/api/cash?branch=${state.branchId}`);
  state.loaded.cash = true;
}

function viewCash() {
  const c = state.cash;
  if (!c) return `<div class="card muted">${t('loading')}</div>`;
  const s = c.session;
  const closed = c.recent.filter((r) => r.status === 'closed');
  const handovers = c.handovers || [];
  const arC = state.lang === 'ar';
  return `
    ${pageHead(t('cash_register'))}
    ${s ? `<div class="card">
      <div class="row" style="justify-content:space-between;flex-wrap:wrap">
        <h2 style="margin:0">${t('register')} · ${esc(s.register)}</h2>
        <div class="row">
          <button class="btn line sm" id="cash-withdraw">${t('withdraw')}</button>
          <button class="btn line sm" id="cash-deposit">${t('deposit')}</button>
          <button class="btn line sm" id="cash-handover">${setupText('تسليم الصندوق', 'Handover')}</button>
          <button class="btn sm" id="cash-close">${t('close_register')}</button>
        </div>
      </div>
      <div class="stats" style="margin-top:12px">
        <div class="stat"><div class="k">${t('opening')}</div><div class="v">${sar(s.opening)}</div></div>
        <div class="stat"><div class="k">${t('cash_sales')}</div><div class="v">${sar(s.cashSales)}</div></div>
        <div class="stat"><div class="k">${t('card_sales')}</div><div class="v">${sar(s.cardSales)}</div></div>
        <div class="stat"><div class="k">${t('expenses_t')}</div><div class="v">${sar(s.expenses)}</div></div>
        <div class="stat"><div class="k">${t('cash_refunds')}</div><div class="v">${sar(s.cashRefunds)}</div></div>
        <div class="stat"><div class="k">${t('expected_cash')}</div><div class="v">${sar(s.expectedCash)}</div></div>
      </div>
      ${s.moves.length ? `<table class="list"><thead><tr><th>${t('time')}</th><th>${t('method')}</th><th>${t('reason')}</th><th>${t('amount')}</th></tr></thead><tbody>
        ${s.moves.map((m) => `<tr><td>${fmtTime(m.ts)}</td><td>${esc(m.kind)}</td><td>${esc(m.reason)}</td><td>${sar(m.amount)}</td></tr>`).join('')}
      </tbody></table>` : ''}
    </div>` : `<div class="card">
      <h2>${t('register_status')}</h2>
      <p class="muted">${t('no_register')}</p>
      <button class="btn" id="cash-open">${t('open_register')}</button>
    </div>`}
    <div class="card" style="margin-top:14px">
      <h2>${t('session')}</h2>
      <table class="list"><thead><tr><th>${t('register')}</th><th>${t('cashier')}</th><th>${t('opened')}</th><th>${t('closed')}</th><th>${t('expected_cash')}</th><th>${t('counted_cash')}</th><th>${t('cash_diff')}</th><th></th></tr></thead>
      <tbody>${closed.length ? closed.map((r) => `<tr>
        <td>${esc(r.register)}</td><td>${esc(r.employee || '')}</td><td>${when(r.opened_at)}</td><td>${when(r.closed_at)}</td>
        <td>${sar(r.expected || 0)}</td><td>${sar(r.counted || 0)}</td><td>${sar(r.difference || 0)}</td>
        <td style="text-align:end"><button class="btn line sm" data-closing="${r.id}">${state.lang === 'ar' ? 'تقرير نهاية اليوم (80 مم)' : 'End of day report (80mm)'}</button></td>
      </tr>`).join('') : emptyRow(8)}</tbody></table>
    </div>
    <div class="card" style="margin-top:14px">
      <h2>${setupText('سجل تسليم الصندوق', 'Cashier handovers')}</h2>
      <table class="list"><thead><tr><th>${t('time')}</th><th>${setupText('من', 'From')}</th><th>${setupText('إلى', 'To')}</th><th>${t('expected_cash')}</th><th>${t('counted_cash')}</th><th>${t('cash_diff')}</th><th>${setupText('ملاحظة', 'Note')}</th></tr></thead>
      <tbody>${handovers.length ? handovers.map((h) => `<tr>
        <td>${when(h.ts)}</td><td>${esc(h.from_employee || '')}</td><td>${esc(h.to_employee || '')}</td>
        <td>${sar(h.expected || 0)}</td><td>${sar(h.counted || 0)}</td><td>${sar(h.difference || 0)}</td><td>${esc(h.note || '')}</td>
      </tr>`).join('') : `<tr><td colspan="7" class="muted">${setupText('لا توجد عمليات تسليم بعد.', 'No handovers yet.')}</td></tr>`}</tbody></table>
    </div>`;
}

function wireCash() {
  if (!state.loaded.cash) { loadCash().then(() => render()).catch((e) => toast(e.message, true)); return; }
  const reload = async () => { state.loaded.cash = false; state.dashboard = null; await loadCash(); render(); };
  document.getElementById('cash-open')?.addEventListener('click', async () => {
    const opening = toHalalas(prompt(t('opening'), '0') || '0');
    try { await api('POST', '/api/cash/open', { opening, register: 'main', branch_id: state.branchId }); await reload(); }
    catch (e) { toast(e.message, true); }
  });
  document.getElementById('cash-withdraw')?.addEventListener('click', () => cashMoveForm('withdraw', reload));
  document.getElementById('cash-deposit')?.addEventListener('click', () => cashMoveForm('deposit', reload));
  document.getElementById('cash-close')?.addEventListener('click', () => closeRegisterForm(reload));
  document.getElementById('cash-handover')?.addEventListener('click', () => handoverForm(reload));
  $app.querySelectorAll('[data-closing]').forEach((b) => b.addEventListener('click', async () => {
    try {
      const res = await api('GET', `/api/cash/${b.dataset.closing}`);
      printClosing(res.session);
    } catch (e) { toast(e.message, true); }
  }));
}

function cashMoveForm(kind, done) {
  openModal(`
    <h2>${t(kind === 'withdraw' ? 'withdraw' : 'deposit')}</h2>
    <div class="err" id="cm-err" hidden></div>
    <label class="field"><span class="req">${t('amount')}</span><input id="cm-amount" type="number" min="0" step="0.5"></label>
    <label class="field"><span>${t('reason')}</span><input id="cm-reason"></label>
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="cm-save">${t('save')}</button>
      <button class="btn line" id="cm-cancel">${t('cancel')}</button>
    </div>`);
  document.getElementById('cm-cancel').addEventListener('click', closeModal);
  document.getElementById('cm-save').addEventListener('click', async () => {
    try {
      await api('POST', '/api/cash/move', { kind, amount: toHalalas(document.getElementById('cm-amount').value),
        reason: document.getElementById('cm-reason').value.trim(), branch_id: state.branchId });
      closeModal(); await done();
    } catch (e) { modalError('cm-err', e); }
  });
}

function closeRegisterForm(done) {
  const s = state.cash.session;
  openModal(`
    <h2>${t('close_register')}</h2>
    <div class="err" id="cl-err" hidden></div>
    <div class="stats">
      <div class="stat"><div class="k">${t('expected_cash')}</div><div class="v">${sar(s.expectedCash)}</div></div>
      <div class="stat"><div class="k">${t('cash_sales')}</div><div class="v">${sar(s.cashSales)}</div></div>
    </div>
    <label class="field"><span class="req">${t('counted_cash')}</span><input id="cl-counted" type="number" min="0" step="0.5" value="${money(s.expectedCash)}"></label>
    <label class="field"><span>${t('notes')}</span><input id="cl-note"></label>
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="cl-save">${t('close_register')}</button>
      <button class="btn line" id="cl-cancel">${t('cancel')}</button>
    </div>`);
  document.getElementById('cl-cancel').addEventListener('click', closeModal);
  document.getElementById('cl-save').addEventListener('click', async () => {
    try {
      const res = await api('POST', '/api/cash/close', {
        session_id: s.id, counted: toHalalas(document.getElementById('cl-counted').value),
        note: document.getElementById('cl-note').value.trim(),
      });
      closeModal(); await done();
      toast(state.lang === 'ar' ? 'تم إغلاق الصندوق. يمكنك طباعة تقرير نهاية اليوم من جلسات الصندوق.' : 'Register closed. You can print the end of day report from Cash sessions.');
    } catch (e) { modalError('cl-err', e); }
  });
}

async function handoverForm(done) {
  const s = state.cash?.session;
  const ar = state.lang === 'ar';
  if (!s) { toast(setupText('افتح الصندوق أولاً.', 'Open the register first.'), true); return; }
  let employees = [];
  try {
    const info = await api('GET', '/api/state');
    const sessionBranch = Number(s.branch_id || state.branchId);
    employees = (info.employees || []).filter((e) => e.name !== s.employee && Number(e.branch_id) === sessionBranch);
  } catch { /* ignore */ }
  openModal(`<h2>${setupText('تسليم الصندوق لموظف آخر', 'Cashier handover')}</h2>
    <p class="muted" style="font-size:12.5px">${setupText('ينتقل الصندوق المفتوح إلى الموظف المختار مع توثيق عدّ النقد. تستمر الفواتير في نفس جلسة الصندوق.', 'The open register moves to the chosen employee with a documented cash count. Sales continue in the same register session.')}</p>
    <div class="err" id="ho-err" hidden></div>
    <div class="cash-stats"><div><span>${setupText('الموظف الحالي', 'Current employee')}</span><b>${esc(s.employee || '-')}</b></div>
      <div><span>${t('expected_cash')}</span><b>${sar(s.expectedCash)}</b></div></div>
    <label class="field"><span class="req">${setupText('الموظف المستلم', 'Receiving employee')}</span>
      <select id="ho-to">${employees.length ? employees.map((e) => `<option value="${esc(e.name)}">${esc(e.name)}</option>`).join('') : `<option value="">${setupText('لا يوجد موظفون آخرون', 'No other employees')}</option>`}</select></label>
    <label class="field"><span class="req">${setupText('النقد المعدود (ر.س)', 'Counted cash (SAR)')}</span><input id="ho-counted" type="number" min="0" step="0.5" value="${money(s.expectedCash)}"></label>
    <label class="field"><span>${setupText('ملاحظة', 'Note')}</span><input id="ho-note" maxlength="300"></label>
    <div class="row" style="margin-top:14px"><button class="btn grow" id="ho-save">${setupText('تسليم الصندوق', 'Hand over register')}</button><button class="btn line" id="ho-cancel">${t('cancel')}</button></div>`);
  document.getElementById('ho-cancel').addEventListener('click', closeModal);
  document.getElementById('ho-save').addEventListener('click', async () => {
    try {
      if (!employees.length) throw new Error(setupText('أضف موظفاً آخر أولاً من صفحة الموظفين.', 'Add another employee first on the Employees page.'));
      const res = await api('POST', '/api/cash/handover', {
        session_id: s.id, to_employee: document.getElementById('ho-to').value,
        counted: toHalalas(document.getElementById('ho-counted').value), note: document.getElementById('ho-note').value.trim(), branch_id: state.branchId,
      });
      closeModal();
      toast(ar ? `تم تسليم الصندوق إلى ${res.handover.to_employee}` : `Register handed over to ${res.handover.to_employee}`);
      await done();
    } catch (e) { modalError('ho-err', e); }
  });
}

function reportStoreName() {
  const seller = state.settings.seller || {};
  const store = state.settings.store || {};
  return seller.name || seller.name_ar || store.name || '';
}

async function printClosing(session) {
  if (!session) return;
  const ar = state.lang === 'ar';
  const seller = state.settings.seller || {};
  const storeName = reportStoreName();
  const kv = (label, value, bold = false) => `<div class="rep-kv${bold ? ' tot' : ''}"><span>${esc(label)}</span><b>${value}</b></div>`;
  const title = t('closing_report');
  const byMethod = session.byMethod || {};
  const madaSales = Number(byMethod.mada || 0);
  const cashSales = Number(byMethod.cash ?? session.cashSales ?? 0);
  const cardSales = Number(byMethod.card ?? Math.max(0, Number(session.cardSales || 0) - madaSales));
  const html = `<!doctype html><html dir="${ar ? 'rtl' : 'ltr'}" lang="${ar ? 'ar' : 'en'}"><head><meta charset="utf-8">
    <title>${esc(title)}</title><style>@page{size:A4;margin:14mm}${reportBaseCss()}</style></head><body><div class="rep">
    <div class="rep-head">
      <div class="rep-store">${esc(storeName)}</div>
      <div class="rep-title">${esc(title)}</div>
      <div class="rep-sub">${esc(session.register || '')}${session.employee ? ` · ${esc(session.employee)}` : ''}<br>${esc(when(session.opened_at))} → ${esc(when(session.closed_at))}</div>
    </div>
    ${kv(setupText('الموظف', 'Employee'), esc(session.employee || '-'))}
    ${kv(t('opening'), money(session.opening || 0))}
    ${kv(t('cash_sales'), money(cashSales))}
    ${kv(t('mada'), money(madaSales))}
    ${kv(t('card_sales'), money(cardSales))}
    ${Number(session.otherSales) ? kv(setupText('مبيعات أخرى', 'Other sales'), money(session.otherSales)) : ''}
    ${kv(t('cash_refunds'), money(session.cashRefunds || 0))}
    ${kv(t('expenses_t'), money(session.expenses || 0))}
    ${kv(t('sales_total'), money(session.total || 0))}
    ${kv(t('vat_total'), money(session.vat || 0))}
    ${kv(t('expected_cash'), money(session.expectedCash || 0), true)}
    ${session.counted === null || session.counted === undefined ? '' : kv(t('counted_cash'), money(session.counted || 0))}
    ${session.counted === null || session.counted === undefined ? '' : kv(t('cash_diff'), signedMoney(session.difference || 0), true)}
    </div></body></html>`;
  const previewOn = !!(printing && printing.getPreview && printing.getPreview('report'));
  const fail = (e) => toast(e?.message || (setupText('تعذرت الطباعة', 'The print did not start')), true);
  // A network printer configured for this branch receives a structured register report.
  if (printing) {
    const printer = printing.defaultPrinter(state.branchId);
    if (printer && printer.transport !== 'browser') {
      const sendNet = async () => {
        const res = await printing.printDocument(printer, printing.buildReportDoc(session), { type: 'register_report' });
        if (res.ok) toast(setupText('تمت طباعة تقرير الصندوق', 'Register report printed'));
      };
      if (previewOn) {
        // Show the same thermal width as the report sent to this printer.
        const pvHtml = withPaper(html, String(printer.paper_width) === '58' ? '58' : '80', false);
        showPrintPreview({ title: setupText('معاينة تقرير الصندوق', 'Register report preview'), html: pvHtml, lang: state.lang, onPrint: () => { sendNet().catch(fail); } });
        return;
      }
      await sendNet().catch(fail);
      return;
    }
  }
  await openPaperPrint(html, true, '80');
}

// ---------- employees ----------
async function loadEmployees() {
  const [res, perms] = await Promise.all([api('GET', '/api/employees'), api('GET', '/api/permissions')]);
  state.employees = res.employees;
  state.roles = res.roles;
  state.perms = perms.permissions;
  state.loaded.employees = true;
}

function viewEmployees() {
  const rows = state.employees || [];
  return `
    ${pageHead(t('employees'), `<button class="btn sm" id="emp-add">${t('add_employee')}</button>`)}
    <div class="card"><table class="list">
      <thead><tr><th>${t('name')}</th><th>${t('role')}</th><th>${t('branches')}</th><th>${t('status')}</th><th></th></tr></thead>
      <tbody>${rows.length ? rows.map((e) => `<tr>
        <td>${esc(e.name)}</td><td>${t(`role_${e.role}`)}</td>
        <td>${esc(state.branches.find((b) => b.id === e.branch_id)?.name || '')}</td>
        <td>${e.active ? t('active') : t('archive')}</td>
        <td style="text-align:end"><button class="btn line sm" data-emp="${e.id}">${t('edit')}</button></td>
      </tr>`).join('') : emptyRow(5)}</tbody></table></div>`;
}

function wireEmployees() {
  if (!state.loaded.employees) { loadEmployees().then(() => render()).catch((e) => toast(e.message, true)); return; }
  document.getElementById('emp-add')?.addEventListener('click', () => employeeForm());
  $app.querySelectorAll('[data-emp]').forEach((b) => b.addEventListener('click', () => {
    employeeForm(state.employees.find((e) => e.id === Number(b.dataset.emp)));
  }));
}

function employeeForm(row) {
  const e = row || { name: '', role: 'cashier', branch_id: state.branchId, active: 1, permissions: '' };
  const current = (() => { try { return JSON.parse(e.permissions || '[]'); } catch { return []; } })();
  openModal(`
    <h2>${row ? t('edit') : t('add_employee')}</h2>
    <div class="err" id="emp-err" hidden></div>
    <div class="row">
      <label class="field grow"><span class="req">${t('name')}</span><input id="emp-name" value="${esc(e.name)}"></label>
      <label class="field grow"><span class="${row ? '' : 'req'}">${t('pin')}</span><input id="emp-pin" inputmode="numeric" placeholder="${row ? '••••' : '1234'}"></label>
    </div>
    <div class="row">
      <label class="field grow"><span>${t('role')}</span><select id="emp-role">${Object.keys(state.roles || {}).map((r) =>
        `<option value="${r}"${r === e.role ? ' selected' : ''}>${t(`role_${r}`)}</option>`).join('')}</select></label>
      <label class="field grow"><span>${t('branches')}</span><select id="emp-branch">${branchOptions(e.branch_id)}</select></label>
    </div>
    <div class="card" style="margin:10px 0"><div class="muted" style="font-size:12px;margin-bottom:6px">${t('permissions')}</div>
      <div class="perm-grid">${(state.perms || []).map((p) => `<label class="row" title="${esc(p)}"><input type="checkbox" class="emp-perm" value="${p}"${current.includes(p) ? ' checked' : ''}> <span>${esc(permLabel(p))}</span></label>`).join('')}</div>
    </div>
    ${row ? `<label class="row"><input type="checkbox" id="emp-active" ${e.active ? 'checked' : ''}> <span>${t('active')}</span></label>` : ''}
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="emp-save">${t('save')}</button>
      <button class="btn line" id="emp-cancel">${t('cancel')}</button>
    </div>`);
  document.getElementById('emp-cancel').addEventListener('click', closeModal);
  document.getElementById('emp-save').addEventListener('click', async () => {
    const body = {
      name: document.getElementById('emp-name').value.trim(),
      role: document.getElementById('emp-role').value,
      branch_id: Number(document.getElementById('emp-branch').value),
      permissions: [...document.querySelectorAll('.emp-perm:checked')].map((i) => i.value),
    };
    const pin = document.getElementById('emp-pin').value.trim();
    if (!row && !/^\d{4,8}$/.test(pin)) { modalError('emp-err', new Error('PIN must be 4 to 8 digits.')); return; }
    if (pin) body.pin = pin;
    if (row) body.active = document.getElementById('emp-active').checked;
    try {
      if (row) await api('PUT', `/api/employees/${row.id}`, body);
      else await api('POST', '/api/employees', body);
      closeModal(); state.loaded.employees = false; render(); toast(t('save'));
    } catch (err) { modalError('emp-err', err); }
  });
}

// ---------- branches ----------
async function loadBranches() {
  const res = await api('GET', '/api/branches');
  state.branches = res.branches;
  state.loaded.branches = true;
}

function viewBranches() {
  const rows = state.branches || [];
  return `
    ${pageHead(t('branches'), `<div class="row">
      ${can('inventory.transfer') && !state.user?.branchId ? `<button class="btn line sm" id="br-transfer">${t('transfer')}</button>` : ''}
      ${can('settings.manage') ? `<button class="btn sm" id="br-add">${t('new_branch')}</button>` : ''}
    </div>`)}
    <div class="card"><table class="list">
      <thead><tr><th>${t('name')}</th><th>${t('phone')}</th><th>${t('address')}</th><th>${t('status')}</th><th></th></tr></thead>
      <tbody>${rows.length ? rows.map((b) => `<tr>
        <td>${esc(b.name)}</td><td dir="ltr">${esc(b.phone || '')}</td><td>${esc(b.address || '')}</td>
        <td>${b.active ? t('active') : t('archive')}</td>
        <td style="text-align:end">${can('settings.manage') ? `<button class="btn line sm" data-br="${b.id}">${t('edit')}</button>` : ''}</td>
      </tr>`).join('') : emptyRow(5)}</tbody></table></div>`;
}

function wireBranches() {
  if (!state.loaded.branches) { loadBranches().then(() => render()).catch((e) => toast(e.message, true)); return; }
  document.getElementById('br-add')?.addEventListener('click', () => branchForm());
  document.getElementById('br-transfer')?.addEventListener('click', transferForm);
  $app.querySelectorAll('[data-br]').forEach((b) => b.addEventListener('click', () => {
    branchForm(state.branches.find((x) => x.id === Number(b.dataset.br)));
  }));
}

function branchForm(row) {
  const b = row || { name: '', phone: '', address: '', active: 1 };
  openModal(`
    <h2>${row ? t('edit') : t('new_branch')}</h2>
    <div class="err" id="br-err" hidden></div>
    <label class="field"><span class="req">${t('name')}</span><input id="br-name" value="${esc(b.name)}"></label>
    <div class="row">
      <label class="field grow"><span>${t('phone')}</span><input id="br-phone" dir="ltr" value="${esc(b.phone || '')}"></label>
      <label class="field grow"><span>${t('address')}</span><input id="br-address" value="${esc(b.address || '')}"></label>
    </div>
    ${row ? `<label class="row"><input type="checkbox" id="br-active" ${b.active ? 'checked' : ''}> <span>${t('active')}</span></label>` : ''}
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="br-save">${t('save')}</button>
      <button class="btn line" id="br-cancel">${t('cancel')}</button>
    </div>`);
  document.getElementById('br-cancel').addEventListener('click', closeModal);
  document.getElementById('br-save').addEventListener('click', async () => {
    const body = { name: document.getElementById('br-name').value.trim(),
      phone: document.getElementById('br-phone').value.trim(), address: document.getElementById('br-address').value.trim() };
    if (row) body.active = document.getElementById('br-active').checked;
    try {
      if (row) await api('PUT', `/api/branches/${row.id}`, body);
      else await api('POST', '/api/branches', body);
      closeModal(); state.loaded.branches = false; render(); toast(t('save'));
    } catch (e) { modalError('br-err', e); }
  });
}

function transferForm() {
  openModal(`
    <h2>${t('transfer')}</h2>
    <div class="err" id="tr-err" hidden></div>
    <label class="field"><span class="req">${t('product')}</span><select id="tr-product">${state.products.map((p) =>
      `<option value="${p.id}">${esc(p.name_en || p.name_ar)} (${p.stock})</option>`).join('')}</select></label>
    <div class="row">
      <label class="field grow"><span>${t('from_branch')}</span><select id="tr-from">${branchOptions(state.branchId)}</select></label>
      <label class="field grow"><span>${t('to_branch')}</span><select id="tr-to">${branchOptions(state.branches.find((b) => b.id !== state.branchId)?.id)}</select></label>
    </div>
    <div class="row">
      <label class="field grow"><span class="req">${t('qty')}</span><input id="tr-qty" type="number" min="1" value="1"></label>
      <label class="field grow"><span>${t('notes')}</span><input id="tr-note"></label>
    </div>
    <div class="row" style="margin-top:14px">
      <button class="btn grow" id="tr-save">${t('transfer')}</button>
      <button class="btn line" id="tr-cancel">${t('cancel')}</button>
    </div>`);
  document.getElementById('tr-cancel').addEventListener('click', closeModal);
  document.getElementById('tr-save').addEventListener('click', async () => {
    try {
      await api('POST', '/api/stock/transfer', {
        product_id: Number(document.getElementById('tr-product').value),
        from_branch: Number(document.getElementById('tr-from').value),
        to_branch: Number(document.getElementById('tr-to').value),
        qty: Number(document.getElementById('tr-qty').value) || 1,
        note: document.getElementById('tr-note').value.trim(),
      });
      state.loaded.moves = false;
      closeModal(); state.products = []; await loadData(); render(); toast(t('transfer'));
    } catch (e) { modalError('tr-err', e); }
  });
}

// ---------- reports suite ----------
const REPORT_KINDS = ['sales_daily', 'products', 'categories', 'employees', 'branches', 'payments', 'profit',
  'expenses', 'vat', 'inventory', 'stock', 'customers', 'suppliers', 'returns', 'cash', 'closing'];
const REPORT_LABELS = {
  sales_daily: ['المبيعات اليومية', 'Daily sales', 'দৈনিক বিক্রয়', 'روزانہ فروخت'], products: ['المبيعات حسب الصنف', 'Sales by product', 'পণ্য অনুযায়ী বিক্রয়', 'پروڈکٹ کے مطابق فروخت'],
  categories: ['المبيعات حسب التصنيف', 'Sales by category', 'বিভাগ অনুযায়ী বিক্রয়', 'کیٹیگری کے مطابق فروخت'], employees: ['أداء الموظفين', 'Employee performance', 'কর্মচারী পারফরম্যান্স', 'ملازم کی کارکردگی'],
  branches: ['أداء الفروع', 'Branch performance', 'শাখা পারফরম্যান্স', 'برانچ کارکردگی'], payments: ['طرق الدفع', 'Payment methods', 'পেমেন্ট পদ্ধতি', 'ادائیگی کے طریقے'],
  profit: ['الأرباح', 'Profit', 'লাভ', 'منافع'], expenses: ['المصروفات', 'Expenses', 'খরচ', 'اخراجات'], vat: ['ضريبة القيمة المضافة', 'VAT', 'ভ্যাট', 'ویلیو ایڈڈ ٹیکس'],
  inventory: ['قيمة المخزون', 'Inventory valuation', 'ইনভেন্টরি মূল্যায়ন', 'انوینٹری ویلیوایشن'], stock: ['حركة المخزون', 'Stock movements', 'স্টক মুভমেন্ট', 'اسٹاک موومنٹ'],
  customers: ['العملاء', 'Customers', 'গ্রাহক', 'کسٹمرز'], suppliers: ['الموردون', 'Suppliers', 'সরবরাহকারী', 'سپلائرز'], returns: ['المرتجعات', 'Returns', 'রিটার্ন', 'واپسی'],
  cash: ['جلسات الصندوق', 'Cash sessions', 'ক্যাশ সেশন', 'کیش سیشن'], closing: ['الإغلاق اليومي', 'Daily closing', 'দৈনিক ক্লোজিং', 'روزانہ کلوزنگ'],
};
const MONEY_COLS = new Set(['total', 'net', 'vat', 'discount', 'profit', 'cost', 'cost_value', 'retail_value', 'amount',
  'opening', 'counted', 'expected', 'difference', 'sales_total', 'balance', 'price', 'line_net', 'gross', 'sales', 'refunds']);
const SUM_COLS = new Set(['count', 'qty', 'sales', 'refunds', 'total', 'net', 'vat', 'discount', 'profit', 'cost', 'cost_value',
  'retail_value', 'amount', 'opening', 'counted', 'expected', 'difference', 'sales_total', 'sales_count', 'balance', 'stock', 'gross']);
// Column sums for the footer row. Unit figures (price, unit cost) and running balances are never summed.
function reportTotals(kind, rows, cols) {
  const skip = kind === 'inventory' ? new Set(['cost', 'price', 'low_stock'])
    : kind === 'stock' ? new Set(['balance', 'stock']) : new Set();
  const sums = {};
  for (const c of cols) {
    if (!SUM_COLS.has(c) || skip.has(c)) continue;
    sums[c] = rows.reduce((acc, r) => acc + (Number(r[c]) || 0), 0);
  }
  return sums;
}
function reportFootRow(kind, rows, cols) {
  if (!rows.length) return '';
  const sums = reportTotals(kind, rows, cols);
  let labelDone = false;
  const cells = cols.map((c) => {
    if (c in sums) return `<td data-l="${esc(colLabel(c))}"><b>${MONEY_COLS.has(c) ? signedMoney(sums[c]) : esc(String(Math.round(sums[c] * 100) / 100))}</b></td>`;
    if (!labelDone) { labelDone = true; return `<td><b>${esc(t('total'))}</b></td>`; }
    return '<td></td>';
  });
  return `<tfoot><tr class="rep-total">${cells.join('')}</tr></tfoot>`;
}
const DATE_COLS = new Set(['ts', 'opened_at', 'closed_at', 'created_at']);
const COL_LABELS = {
  day: ['اليوم', 'Day', 'দিন', 'دن'], count: ['العدد', 'Count', 'সংখ্যা', 'تعداد'], name: ['الاسم', 'Name', 'নাম', 'نام'], qty: ['الكمية', 'Qty', 'পরিমাণ', 'مقدار'],
  method: ['الطريقة', 'Method', 'পদ্ধতি', 'طریقہ'], category: ['التصنيف', 'Category', 'বিভাগ', 'کیٹیگری'], stock: ['المخزون', 'Stock', 'স্টক', 'اسٹاک'],
  barcode: ['الباركود', 'Barcode', 'বারকোড', 'بارکوڈ'], phone: ['الهاتف', 'Phone', 'ফোন', 'فون'], number: ['الرقم', 'Number', 'নম্বর', 'نمبر'],
  reason: ['السبب', 'Reason', 'কারণ', 'وجہ'], register: ['الصندوق', 'Register', 'রেজিস্টার', 'رجسٹر'], status: ['الحالة', 'Status', 'স্ট্যাটাস', 'اسٹیٹس'],
  employee: ['الموظف', 'Employee', 'কর্মচারী', 'ملازم'], kind: ['النوع', 'Kind', 'ধরন', 'قسم'], ref: ['المرجع', 'Ref', 'রেফারেন্স', 'حوالہ'], note: ['ملاحظة', 'Note', 'নোট', 'نوٹ'],
  balance: ['الرصيد', 'Balance', 'ব্যালেন্স', 'بیلنس'], product: ['المنتج', 'Product', 'পণ্য', 'پروڈکٹ'], low_stock: ['حد التنبيه', 'Low stock', 'কম স্টক', 'کم اسٹاک'],
  expiry: ['الانتهاء', 'Expiry', 'মেয়াদ', 'میعاد'], cost: ['التكلفة', 'Cost', 'খরচ', 'لاگت'], price: ['السعر', 'Price', 'দাম', 'قیمت'],
  cost_value: ['قيمة التكلفة', 'Cost value', 'খরচ মূল্য', 'لاگت قیمت'], retail_value: ['قيمة البيع', 'Retail value', 'বিক্রয় মূল্য', 'فروخت قیمت'],
  refund_method: ['طريقة الاسترداد', 'Refund method', 'রিফান্ড পদ্ধতি', 'واپسی طریقہ'], sales_count: ['الفواتير', 'Sales', 'বিক্রয়', 'فروخت'],
  iso: ['التاريخ', 'Date', 'তারিখ', 'تاریخ'], date: ['التاريخ', 'Date', 'তারিখ', 'تاریخ'], ts: ['الوقت', 'Time', 'সময়', 'وقت'], sale: ['الفاتورة', 'Sale', 'বিক্রয়', 'فروخت'],
  supplier: ['المورد', 'Supplier', 'সরবরাহকারী', 'سپلائر'], branch: ['الفرع', 'Branch', 'শাখা', 'برانچ'], username: ['المستخدم', 'Username', 'ব্যবহারকারী', 'صارف نام'],
  role: ['الدور', 'Role', 'ভূমিকা', 'کردار'], email: ['البريد', 'Email', 'ইমেইল', 'ای میل'], address: ['العنوان', 'Address', 'ঠিকানা', 'پتہ'],
  website: ['الموقع', 'Website', 'ওয়েবসাইট', 'ویب سائٹ'], amount: ['المبلغ', 'Amount', 'পরিমাণ', 'رقم'], opening: ['الافتتاحي', 'Opening', 'শুরু', 'آغاز'],
  counted: ['المعدود', 'Counted', 'গণনা', 'گنتی'], difference: ['الفرق', 'Difference', 'পার্থক্য', 'فرق'], expected: ['المتوقع', 'Expected', 'প্রত্যাশিত', 'متوقع'],
  sales: ['المبيعات', 'Sales', 'বিক্রয়', 'فروخت'], refunds: ['المرتجعات', 'Refunds', 'রিফান্ড', 'واپسی'], gross: ['الإجمالي', 'Gross', 'মোট', 'ناخالص'], discount: ['الخصم', 'Discount', 'ছাড়', 'رعایت'], vat: ['الضريبة', 'VAT', 'ভ্যাট', 'ٹیکس'],
  net: ['الصافي', 'Net', 'নিট', 'خالص'], paid: ['المدفوع', 'Paid', 'পরিশোধিত', 'ادا شدہ'], value: ['القيمة', 'Value', 'মূল্য', 'قیمت'],
};
function reportLabel(kind) {
  const pair = REPORT_LABELS[kind] || [kind, kind, kind, kind];
  const idx = state.lang === 'ar' ? 0 : state.lang === 'bn' ? 2 : state.lang === 'ur' ? 3 : 1;
  return pair[idx] || pair[1] || kind;
}
function colLabel(key) {
  if (COL_LABELS[key]) { const _cl = COL_LABELS[key]; const _ci = state.lang === 'ar' ? 0 : state.lang === 'bn' ? 2 : state.lang === 'ur' ? 3 : 1; return _cl[_ci] || _cl[1] || key; }
  const translated = t(key);
  if (translated !== key) return translated;
  return key.replace(/_/g, ' ');
}
function reportCell(key, value) {
  if (value === null || value === undefined || value === '') return '';
  if (DATE_COLS.has(key)) return when(Number(value));
  if (MONEY_COLS.has(key) && !isNaN(Number(value))) return signedMoney(Number(value));
  if (['payment', 'refund_method'].includes(key)) return esc(payName(String(value)));
  return esc(value);
}
async function loadReport() {
  const from = dayStart(state.reportRange.from), to = dayEnd(state.reportRange.to);
  if (state.onlineReadOnly && !onlineOpt('reports'))
    throw new Error(state.lang === 'ar' ? 'التقارير غير مفعّلة لهذا المتجر.' : 'Reports are not enabled for this store.');
  if (state.onlineReadOnly && onlineOpt('offline_cache')) {
    if (!state.cloudSummaries) await loadCloudSummaries();
    state.reportRows = cloudReportFromRows(state.reportKind, from, to);
    return;
  }
  state.reportRows = await api('GET', `/api/reports?kind=${state.reportKind}&from=${from}&to=${to}&branch=${state.branchId}`);
}
function viewReportsPro() {
  const data = state.reportRows;
  const rows = data?.rows || [];
  const cols = rows.length ? Object.keys(rows[0]) : [];
  return `
    ${pageHead(t('reports'), `<button class="btn line sm" id="rep-csv">${t('export_excel')}</button>
      <button class="btn line sm" id="rep-print">${t('print_report')}</button>`)}
    <div class="card">
      <div class="row rep-filter-row" style="margin-bottom:12px;flex-wrap:wrap">
        <label class="field grow"><span>${t('report_kind')}</span><select id="rep-kind">
          ${(state.onlineReadOnly ? ['sales_daily', 'payments', 'vat'] : REPORT_KINDS).map((k) => `<option value="${k}"${k === state.reportKind ? ' selected' : ''}>${reportLabel(k)}</option>`).join('')}
        </select></label>
        <label class="field"><span>${t('from')}</span><input type="date" id="rep-from" value="${state.reportRange.from}"></label>
        <label class="field"><span>${t('to')}</span><input type="date" id="rep-to" value="${state.reportRange.to}"></label>
        <button class="btn" id="rep-apply" style="margin-top:18px">${t('apply')}</button>
      </div>
      <div class="stats">
        <div class="stat"><div class="k">${t('report_kind')}</div><div class="v" style="font-size:15px">${reportLabel(state.reportKind)}</div></div>
        <div class="stat"><div class="k">${t('transactions')}</div><div class="v">${rows.length}</div></div>
        <div class="stat"><div class="k">${t('total')}</div><div class="v">${data ? sar(data.total || 0) : '-'}</div></div>
      </div>
      <div style="overflow:auto"><table class="list">
        <thead><tr>${cols.map((c) => `<th>${esc(colLabel(c))}</th>`).join('')}</tr></thead>
        <tbody>${rows.length ? rows.map((r) => `<tr>${cols.map((c) => `<td>${reportCell(c, r[c])}</td>`).join('')}</tr>`).join('') : emptyRow(Math.max(1, cols.length))}</tbody>
        ${reportFootRow(state.reportKind, rows, cols)}
      </table></div>
    </div>`;
}
function wireReportsPro() {
  if (!state.reportRows) { loadReport().then(() => render()).catch((e) => toast(e.message, true)); return; }
  document.getElementById('rep-apply')?.addEventListener('click', async () => {
    state.reportKind = document.getElementById('rep-kind').value;
    state.reportRange = { from: document.getElementById('rep-from').value || todayStr(), to: document.getElementById('rep-to').value || todayStr() };
    state.reportRows = null; await loadReport().catch((e) => toast(e.message, true)); render();
  });
  document.getElementById('rep-kind')?.addEventListener('change', (e) => { state.reportKind = e.target.value; state.reportRows = null; render(); });
  document.getElementById('rep-csv')?.addEventListener('click', () => exportReportCsv());
  document.getElementById('rep-print')?.addEventListener('click', () => printReport());
}
function exportReportCsv() {
  const rows = state.reportRows?.rows || [];
  if (!rows.length) return toast(t('no_data'), true);
  const cols = Object.keys(rows[0]);
  const head = cols.map((c) => colLabel(c));
  const body = rows.map((r) => cols.map((c) => {
    const v = r[c];
    if (DATE_COLS.has(c) && v) return when(Number(v));
    if (MONEY_COLS.has(c) && v !== null && v !== '') return `${Number(v) < 0 ? '-' : ''}${money(Number(v))}`;
    return String(v ?? '');
  }));
  const sums = reportTotals(state.reportKind, rows, cols);
  let labeled = false;
  const foot = cols.map((c) => {
    if (c in sums) return MONEY_COLS.has(c) ? `${sums[c] < 0 ? '-' : ''}${money(sums[c])}` : String(Math.round(sums[c] * 100) / 100);
    if (!labeled) { labeled = true; return t('total'); }
    return '';
  });
  const csv = [head, ...body, foot].map((line) => line.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  downloadBlob(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }), `${state.reportKind}.csv`);
}
function printReport() {
  const rows = state.reportRows?.rows || [];
  const cols = rows.length ? Object.keys(rows[0]) : [];
  const ar = state.lang === 'ar';
  const title = reportLabel(state.reportKind);
  const html = `<!doctype html><html dir="${ar ? 'rtl' : 'ltr'}" lang="${ar ? 'ar' : 'en'}"><head><meta charset="utf-8"><title>${esc(title)}</title>
    <style>@page{size:A4;margin:12mm}${reportBaseCss()}</style></head><body><div class="rep">
    <div class="rep-head">
      <div class="rep-store">${esc(reportStoreName())}</div>
      <div class="rep-title">${esc(title)}</div>
      <div class="rep-sub">${esc(state.reportRange.from)} → ${esc(state.reportRange.to)}</div>
    </div>
    <table><thead><tr>${cols.map((c) => `<th>${esc(colLabel(c))}</th>`).join('')}</tr></thead><tbody>
    ${rows.map((r) => `<tr>${cols.map((c) => `<td data-l="${esc(colLabel(c))}">${reportCell(c, r[c])}</td>`).join('')}</tr>`).join('')}</tbody>
    ${reportFootRow(state.reportKind, rows, cols)}</table>
    <div class="rep-note">${esc(t('transactions'))}: ${rows.length}</div>
    </div></body></html>`;
  openPaperPrint(html, true, state.reportKind === 'sales_daily' ? '80' : '');
}
async function openPaperPrint(html, stack, forcedPaper = '') {
  const paper = forcedPaper || await pickPaper(state.lang);
  if (!paper) return;
  const styled = withPaper(html, paper, stack);
  const send = async () => {
    // Windows app: print straight to the chosen printer, without a pop-up window.
    if (window.snsDesktop?.printHtml && printing && printing.isDesktop && printing.isDesktop()) {
      // Thermal reports print on the printable width (72mm/48mm), not the full roll width.
      const widthMm = paper === 'a4' ? 210 : paper === '58' ? 48 : 72;
      const clean = styled.replace(/<script>[\s\S]*?<\/script>/gi, '');
      const res = await printing.printWithWindowsPrinter(clean, {
        deviceName: printing.getWindowsPrinter(), widthMm, pageSize: paper === 'a4' ? 'A4' : null, jobKind: 'report',
      });
      toast(res?.ok ? (state.lang === 'ar' ? 'تم إرسال المستند للطباعة' : 'Document sent to the printer') : printerJobError(res), !res?.ok);
      return;
    }
    // Plain web page: print in a hidden frame, so pop-up blockers never stop it.
    await printHtmlInFrame(styled);
  };
  if (printing && printing.getPreview && printing.getPreview('report')) {
    showPrintPreview({ title: state.lang === 'ar' ? 'معاينة الطباعة' : 'Print preview', html: styled, lang: state.lang,
      onPrint: () => { send().catch((e) => toast(e?.message || (state.lang === 'ar' ? 'تعذرت الطباعة' : 'The print did not start'), true)); } });
    return;
  }
  await send();
}

// ---------- receipt designer ----------
function receiptDraft() {
  if (!state.designerDraft) {
    state.designerDraft = { show_thank_you: true, thank_you_pos: 'center', font: 'm', ...JSON.parse(JSON.stringify(state.settings.receipt || {})) };
    state.designerSeller = { crn: '', website: '', branch_name: '', ...(state.settings.seller || {}) };
  }
  return state.designerDraft;
}
function sampleSale() {
  return {
    number: 'SNS-000123', iso: '2026-12-18T14:03:21+03:00', hijri: '٢٨ جمادى الآخرة ١٤٤٨',
    cashier: state.user?.name || 'Cashier', gross: 11500, discount: 500, net: 9565, vat: 1435, total: 11000,
    payment: 'cash', paid: 12000, change_due: 1000, qr: 'AQYxMDEwMDAwMDAwMDAwMDAzAxYxMDEwMTIzNDU2Nzg5', hash: 'sample-hash-for-preview-only', status: 'completed',
  };
}
function sampleItems() {
  return [{ name_ar: 'قهوة عربية', name_en: 'Arabic coffee', qty: 2, price: 2500, line_total: 5000, line_net: 4348, line_vat: 652, sku: 'SKU-1' },
    { name_ar: 'تمر سكري', name_en: 'Sukkari dates', qty: 1, price: 6500, line_total: 6500, line_net: 5652, line_vat: 848, sku: 'SKU-2' }];
}
function receiptPreviewLang(draft) {
  if (draft?.lang === 'ar' || draft?.lang === 'en') return draft.lang;
  return state.lang === 'ar' ? 'ar' : 'en';
}
function designerPreview() {
  const draft = { ...receiptDraft() };
  const settings = { ...state.settings, receipt: draft, seller: { ...(state.settings.seller || {}), ...(state.designerSeller || {}) } };
  return receiptHtml(sampleSale(), sampleItems(), settings);
}
const RD_GROUPS = [
  ['receipt_details', [['show_logo', 'show_logo'], ['show_cashier', 'show_cashier'], ['show_customer', 'show_customer'],
    ['show_branch', 'show_branch'], ['show_item_sku', 'show_item_sku']]],
  ['receipt_tax', [['show_vat_no', 'show_vat_no'], ['show_crn', 'show_crn'], ['show_address', 'show_address'],
    ['show_phone', 'show_phone'], ['show_email', 'show_email'], ['show_vat_lines', 'vat'], ['show_hijri', 'show_hijri']]],
  ['receipt_output', [['show_payment', 'show_payment'], ['show_barcode', 'show_barcode'], ['auto_print', 'auto_print']]],
];
function printerSetupSteps(d) {
  const a4 = d.width === 'a4';
  return t('printer_setup_steps').replace('{paper}', a4 ? 'A4' : d.width === '58' ? '58mm' : '80mm')
    .replace('{margins}', t(a4 ? 'default_margins' : 'no_margins'));
}
function designerCard() {
  if (!can('settings.manage')) return '';
  const d = receiptDraft();
  const paper = d.width === 'a4' ? 'A4' : d.width === '58' ? '58mm' : '80mm';
  const sel = (key, options) => `<select data-rd="${key}">${options.map(([v, label]) =>
    `<option value="${v}"${String(d[key]) === String(v) ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
  const toggle = (key, label) => `<label class="toggle-item"><input type="checkbox" data-rd="${key}" ${d[key] ? 'checked' : ''}> <span>${t(label) === label ? label : t(label)}</span></label>`;
  return `<div class="card receipt-designer" id="designer-card">
    <div class="designer-head">
      <div>
        <h2>${t('receipt_designer')}</h2>
        <p class="muted">${t('design_hint')}</p>
      </div>
      <div class="row designer-actions">
        <button class="btn line sm" id="rd-test">${t('test_print')}</button>
        <button class="btn line sm" id="rd-reset">${t('reset_design')}</button>
        <button class="btn sm" id="rd-save">${t('save_design')}</button>
      </div>
    </div>
    <div class="designer">
      <div class="designer-controls">
        <section class="designer-block">
          <h3>${t('receipt_layout')}</h3>
          <div class="settings-form-grid settings-form-grid-3">
            <label class="field"><span>${t('width')}</span>${sel('width', [['80', '80mm'], ['58', '58mm'], ['a4', 'A4']])}</label>
            <label class="field"><span>${t('font')}</span>${sel('font', [['s', 'S'], ['m', 'M'], ['l', 'L'], ['xl', 'XL'], ['xxl', 'XXL']])}</label>
            <label class="field"><span>${t('layout')}</span>${sel('layout', [['classic', 'Classic'], ['modern', 'Modern']])}</label>
            <label class="field"><span>${t('logo_pos')}</span>${sel('logo_pos', [['center', 'Center'], ['start', 'Start'], ['end', 'End']])}</label>
            <label class="field"><span>${t('align')}</span>${sel('align', [['center', 'Center'], ['start', 'Start'], ['end', 'End']])}</label>
            <label class="field"><span>${t('cashier_pos')}</span>${sel('cashier_pos', [['center', t('pos_center')], ['left', t('pos_left')], ['right', t('pos_right')]])}</label>
            <label class="field"><span>${t('spacing')}</span>${sel('spacing', [['tight', 'Compact'], ['normal', 'Normal'], ['wide', 'Wide']])}</label>
            <label class="field"><span>${t('receipt_language')}</span>${sel('lang', [['auto', t('lang_auto')], ['ar', 'العربية'], ['en', 'English']])}</label>
          </div>
          <h3 style="margin-top:12px">${setupText('الهوامش (بالمليمتر)', 'Margins (millimeters)')}</h3>
          <p class="muted" style="font-size:12px;margin:0 0 8px">${setupText('اتركها 0 للطباعة التلقائية المناسبة. زد الهامش فقط لإضافة مسافة بيضاء إضافية على أي جانب.', 'Keep 0 for automatic fit. Raise a value only to add extra white space at that side.')}</p>
          <div class="settings-form-grid">
            <label class="field"><span>${setupText('أعلى', 'Top')}</span><input type="number" min="0" max="20" step="0.5" data-rd="margin_top" value="${Number(d.margin_top) || 0}"></label>
            <label class="field"><span>${setupText('يسار', 'Left')}</span><input type="number" min="0" max="20" step="0.5" data-rd="margin_left" value="${Number(d.margin_left) || 0}"></label>
            <label class="field"><span>${setupText('يمين', 'Right')}</span><input type="number" min="0" max="20" step="0.5" data-rd="margin_right" value="${Number(d.margin_right) || 0}"></label>
            <label class="field"><span>${setupText('أسفل', 'Bottom')}</span><input type="number" min="0" max="20" step="0.5" data-rd="margin_bottom" value="${Number(d.margin_bottom) || 0}"></label>
          </div>
        </section>
        <section class="designer-block">
          <h3>${t('receipt_content')}</h3>
          <div class="settings-form-grid">
            <label class="field"><span>${t('header_ar')}</span><input data-rd="header_ar" value="${esc(d.header_ar || '')}"></label>
            <label class="field"><span>${t('header_en')}</span><input data-rd="header_en" dir="ltr" value="${esc(d.header_en || '')}"></label>
            <label class="field"><span>${t('thank_you')}</span><input data-rd="thank_you_ar" value="${esc(d.thank_you_ar || '')}" placeholder="${esc(d.footer_ar || '')}"></label>
            <label class="field"><span>${t('thank_you')} EN</span><input data-rd="thank_you_en" dir="ltr" value="${esc(d.thank_you_en || '')}" placeholder="${esc(d.footer_en || '')}"></label>
            <label class="field"><span>${t('thank_you_pos')}</span>${sel('thank_you_pos', [['center', t('pos_center')], ['left', t('pos_left')], ['right', t('pos_right')]])}</label>
          </div>
          <div class="toggle-grid" style="margin-top:8px">${toggle('show_thank_you', 'show_thank_you')}</div>
        </section>
        <section class="designer-block">
          <h3>${t('receipt_details')}</h3>
          <div class="toggle-grid">${RD_GROUPS[0][1].map(([key, label]) => toggle(key, label)).join('')}</div>
        </section>
        <section class="designer-block">
          <h3>${t('receipt_tax')}</h3>
          <div class="toggle-grid">${RD_GROUPS[1][1].map(([key, label]) => toggle(key, label)).join('')}</div>
          <div class="settings-form-grid" style="margin-top:10px">
            <label class="field span-2"><span>${t('receipt_phone')}</span><input data-rd="phone" dir="ltr" inputmode="tel" value="${esc(d.phone || '')}" placeholder="${esc(state.settings.seller?.phone || state.settings.store?.phone || '')}"></label>
          </div>
          <p class="designer-note">${t('receipt_phone_hint')}</p>
          <div class="settings-form-grid" style="margin-top:10px">
            <label class="field"><span>${t('crn')}</span><input data-sd="crn" dir="ltr" value="${esc(state.designerSeller?.crn || '')}"></label>
            <label class="field"><span>${t('branch_name')}</span><input data-sd="branch_name" value="${esc(state.designerSeller?.branch_name || '')}"></label>
            <label class="field span-2"><span>${t('website')}</span><input data-sd="website" dir="ltr" value="${esc(state.designerSeller?.website || '')}"></label>
          </div>
        </section>
        <section class="designer-block">
          <h3>${t('receipt_output')}</h3>
          <div class="toggle-grid">${RD_GROUPS[2][1].map(([key, label]) => toggle(key, label)).join('')}</div>
          <p class="designer-note">${t('barcode_optional_hint')}</p>
        </section>
      </div>
      <div class="designer-side">
        <div class="designer-preview-head">
          <div class="row" id="rd-lang-tabs">
            <button type="button" class="btn sm ${receiptPreviewLang(d) === 'ar' ? '' : 'line'}" data-rd-lang="ar">عربي ${paper}</button>
            <button type="button" class="btn sm ${receiptPreviewLang(d) === 'en' ? '' : 'line'}" data-rd-lang="en">English ${paper}</button>
          </div>
          <p class="muted">${t('preview_language')}</p>
        </div>
        <div class="designer-preview" id="rd-preview">${designerPreview()}</div>
        <details class="printer-setup">
          <summary>${t('printer_setup')}</summary>
          <p>${t('printer_setup_hint')}</p>
          <p id="printer-steps">${printerSetupSteps(d)}</p>
        </details>
      </div>
    </div>
  </div>`;
}
function wireDesigner() {
  const draft = receiptDraft();
  const repaint = () => {
    const box = document.getElementById('rd-preview');
    if (box) {
      box.innerHTML = designerPreview();
      fitA4Preview(box.querySelector('.receipt'));
    }
    document.querySelectorAll('[data-rd-lang]').forEach((b) => {
      b.className = `btn sm ${b.dataset.rdLang === receiptPreviewLang(draft) ? '' : 'line'}`;
      b.textContent = `${b.dataset.rdLang === 'ar' ? 'عربي' : 'English'} ${draft.width === 'a4' ? 'A4' : draft.width === '58' ? '58mm' : '80mm'}`;
    });
    const steps = document.getElementById('printer-steps');
    if (steps) steps.textContent = printerSetupSteps(draft);
  };
  document.querySelectorAll('[data-rd-lang]').forEach((b) => b.addEventListener('click', () => {
    draft.lang = b.dataset.rdLang;
    const langSel = document.querySelector('[data-rd="lang"]');
    if (langSel) langSel.value = draft.lang;
    repaint();
  }));
  document.querySelectorAll('[data-rd]').forEach((el) => el.addEventListener('change', () => {
    const key = el.dataset.rd;
    if (el.type === 'checkbox') draft[key] = el.checked;
    else if (key === 'width' || key === 'font') draft[key] = el.value;
    else draft[key] = el.value;
    repaint();
  }));
  document.querySelectorAll('input[type="number"][data-rd]').forEach((el) => el.addEventListener('input', () => {
    draft[el.dataset.rd] = el.value;
    repaint();
  }));
  document.querySelectorAll('[data-sd]').forEach((el) => el.addEventListener('input', () => {
    state.designerSeller = state.designerSeller || {};
    state.designerSeller[el.dataset.sd] = el.value;
    repaint();
  }));
  document.getElementById('rd-reset')?.addEventListener('click', () => {
    state.designerDraft = null; state.designerSeller = null; render();
  });
  document.getElementById('rd-test')?.addEventListener('click', () => {
    const testDraft = { ...draft };
    const settings = { ...state.settings, receipt: testDraft, seller: { ...(state.settings.seller || {}), ...(state.designerSeller || {}) } };
    showReceipt(sampleSale(), sampleItems(), false, settings, { noNetwork: true });
  });
  document.getElementById('rd-save')?.addEventListener('click', async () => {
    try {
      const res = await api('PUT', '/api/settings', {
        receipt: draft,
        seller: { crn: state.designerSeller?.crn || '', branch_name: state.designerSeller?.branch_name || '', website: state.designerSeller?.website || '' },
      });
      if (res.settings) state.settings = applyLocalLogo(res.settings);
      state.designerDraft = null; state.designerSeller = null;
      await loadData(); render(); toast(t('save_design'));
    } catch (e) { toast(e.message, true); }
  });
  requestAnimationFrame(() => fitA4Preview(document.querySelector('#rd-preview .receipt')));
}

// ---------- settings tabs and tax return ----------
function wireSettingsTabs() {
  const apply = () => {
    document.querySelectorAll('[data-stab]').forEach((b) => {
      const on = b.dataset.stab === state.settingsTab;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    document.querySelectorAll('[data-spanel]').forEach((p) => p.classList.toggle('is-active', p.dataset.spanel === state.settingsTab));
    requestAnimationFrame(() => fitA4Preview(document.querySelector('#rd-preview .receipt')));
  };
  document.querySelectorAll('[data-stab]').forEach((b) => b.addEventListener('click', () => {
    state.settingsTab = b.dataset.stab;
    try { localStorage.setItem('pos_settings_tab', state.settingsTab); } catch { /* ignore */ }
    apply();
    if (state.settingsTab === 'devices' && printersUI) printersUI.initSection();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }));
  apply();
}
function taxPeriodRange(kind) {
  const now = new Date(Date.now() + DAY_TZ);
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();
  const iso = (yy, mm, dd) => `${yy}-${String(mm + 1).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  let fromMonth = 0;
  if (kind === 'month') fromMonth = m;
  else if (kind === 'quarter') fromMonth = Math.floor(m / 3) * 3;
  return { from: iso(y, fromMonth, 1), to: iso(y, m, d) };
}
function taxTotals(rows) {
  return rows.reduce((acc, r) => ({
    sales: acc.sales + Number(r.sales || 0), refunds: acc.refunds + Number(r.refunds || 0),
    net: acc.net + Number(r.net || 0), vat: acc.vat + Number(r.vat || 0), total: acc.total + Number(r.total || 0),
  }), { sales: 0, refunds: 0, net: 0, vat: 0, total: 0 });
}
function taxReportHtml(report) {
  const seller = state.settings.seller || {};
  const rows = report.rows || [];
  const tot = taxTotals(rows);
  const arT = state.lang === 'ar';
  const title = arT ? 'الإقرار الضريبي' : 'VAT return';
  const kv = (label, value) => `<div class="rep-kv"><span>${esc(label)}</span><b>${value}</b></div>`;
  return `<!doctype html><html dir="${arT ? 'rtl' : 'ltr'}" lang="${arT ? 'ar' : 'en'}"><head><meta charset="utf-8"><title>${title}</title>
    <style>@page{size:A4;margin:12mm}${reportBaseCss()}</style></head><body><div class="rep">
    <div class="rep-head">
      <div class="rep-store">${esc(reportStoreName())}</div>
      <div class="rep-title">${title}</div>
      <div class="rep-sub">${arT ? 'رقم الضريبة' : 'VAT no'}: ${esc(seller.vat || '-')} · ${esc(report.from)} → ${esc(report.to)}</div>
    </div>
    ${kv(arT ? 'المبيعات قبل الضريبة' : 'Taxable sales', money(tot.net))}
    ${kv(arT ? 'الضريبة المستحقة' : 'VAT due', money(tot.vat))}
    ${kv(arT ? 'المرتجعات' : 'Refunds', money(tot.refunds))}
    ${kv(arT ? 'الإجمالي مع الضريبة' : 'Gross total', money(tot.total))}
    <table><thead><tr><th>${arT ? 'اليوم' : 'Day'}</th><th>${arT ? 'قبل الضريبة' : 'Net'}</th><th>${arT ? 'الضريبة' : 'VAT'}</th><th>${arT ? 'الإجمالي' : 'Total'}</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><td data-l="${arT ? 'اليوم' : 'Day'}">${esc(r.day || '')}</td><td data-l="${arT ? 'قبل الضريبة' : 'Net'}">${money(r.net || 0)}</td><td data-l="${arT ? 'الضريبة' : 'VAT'}">${money(r.vat || 0)}</td><td data-l="${arT ? 'الإجمالي' : 'Total'}">${money(r.total || 0)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td>${arT ? 'الإجمالي' : 'Total'}</td><td data-l="${arT ? 'قبل الضريبة' : 'Net'}">${money(tot.net)}</td><td data-l="${arT ? 'الضريبة' : 'VAT'}">${money(tot.vat)}</td><td data-l="${arT ? 'الإجمالي' : 'Total'}">${money(tot.total)}</td></tr></tfoot></table>
    </div></body></html>`;
}
function renderTaxReport() {
  const host = document.getElementById('tax-out');
  const report = state.taxReport;
  if (!host || !report) return;
  const rows = report.rows || [];
  const tot = taxTotals(rows);
  const arT = state.lang === 'ar';
  const printBtn = document.getElementById('tax-print');
  const csvBtn = document.getElementById('tax-csv');
  if (printBtn) printBtn.disabled = false;
  if (csvBtn) csvBtn.disabled = false;
  host.innerHTML = `<div class="tax-cards">
      <div><span>${arT ? 'المبيعات قبل الضريبة' : 'Taxable sales'}</span><b>${money(tot.net)}</b></div>
      <div><span>${arT ? 'الضريبة المستحقة' : 'VAT due'}</span><b>${money(tot.vat)}</b></div>
      <div><span>${arT ? 'المرتجعات' : 'Refunds'}</span><b>${money(tot.refunds)}</b></div>
      <div><span>${arT ? 'الإجمالي مع الضريبة' : 'Gross total'}</span><b>${money(tot.total)}</b></div>
    </div>
    ${rows.length ? `<div class="prod-table-wrap" style="overflow:auto"><table class="list"><thead><tr><th>${arT ? 'اليوم' : 'Day'}</th><th>${arT ? 'قبل الضريبة' : 'Net'}</th><th>${arT ? 'الضريبة' : 'VAT'}</th><th>${arT ? 'الإجمالي' : 'Total'}</th></tr></thead>
      <tbody>${rows.map((r) => `<tr><td>${esc(r.day || '')}</td><td>${money(r.net || 0)}</td><td>${money(r.vat || 0)}</td><td>${money(r.total || 0)}</td></tr>`).join('')}</tbody></table></div>`
      : `<p class="muted">${arT ? 'لا توجد مبيعات في هذه الفترة.' : 'No sales in this period.'}</p>`}`;
}
async function runTaxReturn() {
  const from = document.getElementById('tax-from')?.value;
  const to = document.getElementById('tax-to')?.value;
  if (!from || !to) return toast(t('fill_fields'), true);
  if (from > to) return toast(setupText('تاريخ البداية بعد تاريخ النهاية.', 'The start date is after the end date.'), true);
  const btn = document.getElementById('tax-run');
  if (btn) btn.disabled = true;
  try {
    const data = await api('GET', `/api/reports?kind=vat&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&branch=${state.branchId}`);
    state.taxRange = { from, to };
    state.taxReport = { from, to, rows: data.rows || [] };
    renderTaxReport();
  } catch (e) { toast(e.message, true); }
  finally { if (btn) btn.disabled = false; }
}
function wireTaxReturn() {
  const runBtn = document.getElementById('tax-run');
  if (!runBtn) return;
  const quick = document.getElementById('tax-quick');
  quick?.addEventListener('change', () => {
    const range = taxPeriodRange(quick.value);
    const fromEl = document.getElementById('tax-from'); const toEl = document.getElementById('tax-to');
    if (fromEl) fromEl.value = range.from; if (toEl) toEl.value = range.to;
    runTaxReturn();
  });
  runBtn.addEventListener('click', runTaxReturn);
  document.getElementById('tax-print')?.addEventListener('click', async () => {
    if (!state.taxReport) return;
    const html = taxReportHtml(state.taxReport);
    if (!(printing && printing.isDesktop && printing.isDesktop())) { openPaperPrint(html, true); return; }
    const sendTax = async () => {
      const res = await printing.printWithWindowsPrinter(html, { deviceName: printing.getWindowsPrinter(), widthMm: 210, pageSize: 'A4', jobKind: 'report' });
      toast(res.ok ? setupText('تم إرسال الإقرار للطباعة', 'Tax return sent to the printer') : printerJobError(res), !res.ok);
    };
    if (printing.getPreview && printing.getPreview('report')) {
      showPrintPreview({ title: setupText('الإقرار الضريبي', 'Tax return'), html, lang: state.lang, onPrint: () => { sendTax(); } });
    } else await sendTax();
  });
  document.getElementById('tax-csv')?.addEventListener('click', () => {
    if (!state.taxReport) return;
    const r = state.taxReport; const tot = taxTotals(r.rows || []);
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [
      [q('From'), q(r.from)], [q('To'), q(r.to)], [],
      ['Day', 'Taxable sales', 'VAT', 'Gross total'],
      ...(r.rows || []).map((x) => [q(x.day || ''), (Number(x.net || 0) / 100).toFixed(2), (Number(x.vat || 0) / 100).toFixed(2), (Number(x.total || 0) / 100).toFixed(2)]),
      ['TOTAL', (tot.net / 100).toFixed(2), (tot.vat / 100).toFixed(2), (tot.total / 100).toFixed(2)],
    ];
    downloadBlob(new Blob(['\uFEFF' + lines.map((row) => row.join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), `sns-tax-return-${r.from}-to-${r.to}.csv`);
  });
  if (state.taxRange && state.taxReport) renderTaxReport();
}

function wireReceiptPreviewToggle() {
  document.querySelectorAll('[data-print-preview]').forEach((el) => {
    if (el.dataset.ppBound) return;
    el.dataset.ppBound = '1';
    el.addEventListener('change', () => {
      if (printing && printing.setPreview) printing.setPreview(el.dataset.printPreview, el.checked);
      document.querySelectorAll(`[data-print-preview="${el.dataset.printPreview}"]`).forEach((x) => { x.checked = el.checked; });
      toast(el.checked
        ? setupText('ستظهر المعاينة قبل الطباعة', 'The preview will show before printing')
        : setupText('سيتم الطباعة مباشرة', 'It will print directly'));
    });
  });
}
async function wireCloudSync() {
  const card = document.getElementById('cloud-sync-card');
  if (!card) return;
  const err = document.getElementById('cloud-sync-err');
  const statusEl = document.getElementById('cloud-sync-status');
  const urlEl = document.getElementById('cloud-url');
  const emailEl = document.getElementById('cloud-email');
  const passEl = document.getElementById('cloud-pass');
  const showErr = (msg) => { if (err) { err.textContent = msg; err.hidden = !msg; } };
  const paintStatus = (info) => {
    if (!statusEl) return;
    if (info?.url) urlEl.value = info.url;
    if (info?.email) emailEl.value = info.email;
    if (!info || !info.connected) {
      const ended = info?.error === 'session_expired' || info?.error === 'owner_only';
      statusEl.textContent = ended
        ? setupText('انتهت جلسة المتجر الإلكتروني. أعد الربط بحساب المالك.', 'The online store session ended. Connect again with the owner account.')
        : setupText('غير مربوط بعد.', 'Not connected yet.');
      return;
    }
    const when = info.lastSyncAt ? new Date(info.lastSyncAt).toLocaleString(state.lang === 'ar' ? 'ar-SA' : state.lang === 'ur' ? 'ur-PK' : state.lang === 'bn' ? 'bn-BD' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '';
    statusEl.textContent = when
      ? setupText(`مربوط. آخر إرسال: ${when}`, `Connected. Last sent: ${when}`)
      : setupText('مربوط. لم يُرسل ملخص بعد.', 'Connected. No summary sent yet.');
  };
  try {
    const res = await fetch('/local-cloud/status');
    if (!res.ok) { card.remove(); return; }
    paintStatus(await res.json());
  } catch { card.remove(); return; }
  document.getElementById('cloud-connect')?.addEventListener('click', async () => {
    showErr('');
    const res = await fetch('/local-cloud/connect', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: urlEl.value.trim(), email: emailEl.value.trim(), secret: passEl.value }) }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (!res || !res.ok) { showErr(data.error?.message || setupText('تعذر الربط. تحقق من الرابط والبريد وكلمة المرور.', 'Could not connect. Check the link, email and password.')); return; }
    passEl.value = '';
    paintStatus(data);
    toast(setupText('تم ربط المتجر الإلكتروني', 'Online store connected'));
  });
  document.getElementById('cloud-sync-now')?.addEventListener('click', async () => {
    showErr('');
    const res = await fetch('/local-cloud/sync', { method: 'POST', headers: { 'content-type': 'application/json' } }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (!res || !res.ok) {
      showErr(data.error?.message || setupText('تعذر إرسال الملخص الآن. حاول مرة أخرى.', 'Could not send the summary now. Try again.'));
      try { const status = await fetch('/local-cloud/status'); if (status.ok) paintStatus(await status.json()); } catch { /* keep the message */ }
      return;
    }
    paintStatus({ connected: true, url: urlEl.value.trim(), email: emailEl.value.trim(), lastSyncAt: data.lastSyncAt });
    toast(setupText('تم إرسال ملخص اليوم', 'Today summary sent'));
  });
}

// wire the consolidated receipt designer on the settings screen
const baseWireSettings = wireSettings;
wireSettings = function () {
  baseWireSettings(); wireDesigner();
  wireSettingsTabs(); wireTaxReturn(); wireReceiptPreviewToggle(); wireCloudSync();
  if (printersUI) { try { printersUI.renderPrintersSection(); } catch { /* keep */ } }
  alertsUI?.wireSettingsCard();
  if (printersUI) { printersUI.wire(); printersUI.initSection(); }
};

// ---------- router wiring ----------
document.addEventListener('keydown', (event) => {
  // The preview overlay handles its own Escape key. Do not close a form under it.
  if (document.querySelector('.print-preview-back')) return;
  const orig = event.target;
  const inField = orig instanceof HTMLElement && (orig.matches('input,textarea,select') || orig.isContentEditable);
  if (inField && $modal.innerHTML) {
    // Let every key reach the open form. Only Escape closes it.
    if (event.key === 'Escape') { $modal.innerHTML = ''; event.preventDefault(); }
    return;
  }
  if (event.key === 'Escape') {
    if ($modal.innerHTML) { $modal.innerHTML = ''; return; }
    if (state.view === 'pos' && state.authed) {
      if (state.posSheet) { setPosSheet(false); event.preventDefault(); return; }
      const openMenu = document.querySelector('.pos-more-menu[open]');
      if (openMenu) { openMenu.removeAttribute('open'); return; }
      const active = document.activeElement;
      const search = document.getElementById('pos-search');
      if (active && active === search && search.value) {
        state.query = ''; state.posLimit = 80; refreshPos(); event.preventDefault(); return;
      }
      const scan = document.getElementById('scan-input');
      if (scan && active && active !== scan && active.matches?.('input,select,textarea')) { scan.focus(); event.preventDefault(); }
    }
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && state.authed) {
    event.preventDefault(); openQuickPalette(); return;
  }
  if (state.view !== 'pos' || !state.authed || $modal.innerHTML) return;
  const target = event.target;
  const typing = target instanceof HTMLElement && (target.matches('input,textarea,select') || target.isContentEditable);
  const fkeys = {
    F1: () => newInvoice(true), F2: () => { if (state.cart.length) holdAndNew(); }, F3: discountModal,
    F4: pendingInvoicesModal, F5: f2Action, F6: customerPicker, F7: focusPaymentMethod, F8: focusProductSearch, F9: checkout,
  };
  if (fkeys[event.key] && !event.ctrlKey && !event.altKey && !event.metaKey) { event.preventDefault(); fkeys[event.key](); return; }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault(); focusProductSearch(); return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault(); checkout(); return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b') {
    event.preventDefault(); togglePosSidebar(); return;
  }
  if (typing) return;
  if (event.key.length === 1 && /[A-Za-z0-9\u0600-\u06FF_-]/.test(event.key)) {
    const scan = document.getElementById('scan-input');
    if (scan) { scan.focus(); return; }
  }
  if (event.key === 'Delete') {
    let idx = state.posActive;
    if (idx < 0 && state.posSel.length) idx = state.cart.findIndex((l) => state.posSel.includes(l.id));
    if (idx >= 0 && state.cart[idx]) {
      event.preventDefault();
      const removed = state.cart.splice(idx, 1)[0];
      if (removed) state.posSel = state.posSel.filter((id) => id !== removed.id);
      state.posActive = -1; state.focusScan = true; refreshPos(); return;
    }
  }
  if (event.key === '?') { event.preventDefault(); shortcutsModal(); }
});
// The open bill is saved on every change and restored on the next launch, so
// closing the window never needs a confirmation prompt.
window.addEventListener('pagehide', () => { try { recovery?.save(); } catch { /* ignore */ } });
const oldRender = render;
render = function () {
  oldRender();
  // Wire handlers only when the app shell is actually on screen.
  if (!state.authed || state.needsOnboarding || !state.dataReady) return;
  if (state.onlineReadOnly) {
    if (state.user?.employeeId) return;
    if (state.view === 'sales') wireCloudSales();
    else if (state.view === 'reports') wireReportsPro();
    else if (state.view === 'insights') wireCloudSmart();
    else if (state.view === 'dashboard') wireCloudDashboard();
    // No visible section still syncs the saved copy, so switched-off fields are
    // removed from the device.
    else if (state.view === 'none' && onlineOpt('offline_cache') && !state.cloudSummaries) loadCloudSummaries().catch(() => {});
    return;
  }
  document.querySelector('.workspace')?.classList.toggle('pos-wide', state.view === 'pos');
  if (state.view === 'pos') wirePos();
  else if (state.view === 'inventory') wireInventory();
  else if (state.view === 'sales') wireSales();
  else if (state.view === 'reports') wireReportsPro();
  else if (state.view === 'insights') smart().wireSmart();
  else if (state.view === 'dashboard') wireDashboard();
  else if (state.view === 'customers') wireParty('customers');
  else if (state.view === 'suppliers') wireParty('suppliers');
  else if (state.view === 'purchases') wirePurchases();
  else if (state.view === 'expenses') wireExpenses();
  else if (state.view === 'cash') wireCash();
  else if (state.view === 'employees') wireEmployees();
  else if (state.view === 'branches') wireBranches();
  else if (state.view === 'advanced') wireAdvanced();
  else if (state.view === 'settings') wireSettings();
  alertsUI?.wireBell();
  recovery?.save();
};
let offline = null, recovery = null, printing = null, printersUI = null, alertsUI = null;
boot().then(() => {
  printing = initPrinting({ state, api, toast, sar, money, esc });
  printersUI = initPrintersUI({ state, api, esc, toast, openModal, closeModal, can, printing });
  alertsUI = initAlerts({ state, api, toast, openModal, closeModal, sar, can, esc, render: () => render(), navigate: (view) => { state.view = view; render(); } });
  recovery = initRecovery({ state, render: () => render(), openModal, closeModal, toast, sar, money, esc, key: `pos_tx_draft${tenantSlug ? `_${tenantSlug}` : ''}` });
  offline = initOffline({ state, api, toast, render: () => render(), loadData, openModal, closeModal, sar, esc });
  if (state.authed && state.dataReady && !state.onlineReadOnly) {
    printing.loadPrinters().catch(() => {});
    alertsUI.load();
    if (state.view === 'settings') printersUI.initSection();
    alertsUI.wireBell();
    setTimeout(() => recovery.offer(), 400);
  }
  setInterval(() => { if (state.authed && state.dataReady && !state.onlineReadOnly) alertsUI.load(); }, 60000);
  offline.flush();
}).catch((error) => {
  try { renderBootFailure(String(error?.message || error || 'Unknown error')); } catch { /* ignore */ }
});

