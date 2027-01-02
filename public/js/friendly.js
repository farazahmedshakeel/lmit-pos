// Customer-friendly messages for SnS PoS.
import { UI_BN, UI_UR } from './i18n-extra.js';
// Ordinary customers must never see technical errors (HTTP codes, SQL, JSON,
// stack traces, database or worker wording). Every failure is translated here
// into plain language that says what happened, whether the work is safe, and
// what to do next. Technical details stay in the protected diagnostics area.

function pickMessage(text, lang) {
  if (lang === 'ar') return text.ar;
  if (lang === 'bn') return UI_BN[text.en] || text.en;
  if (lang === 'ur') return UI_UR[text.en] || text.en;
  return text.en;
}

const MESSAGES = {
  offline: {
    en: "You're currently offline. Your supermarket can continue selling. Sales are saved on this computer and sent when the internet returns.",
    ar: 'لا يوجد اتصال بالإنترنت حالياً. يمكنك متابعة البيع في السوبرماركت. تُحفظ المبيعات على هذا الجهاز وتُرسل عند عودة الاتصال.',
  },
  internet_required: {
    en: 'Connect to the internet to finish setup and sign in. The first use of a new install needs internet.',
    ar: 'اتصل بالإنترنت لإكمال الإعداد وتسجيل الدخول. أول استخدام للتطبيق بعد التثبيت يحتاج إلى الإنترنت.',
  },
  printer: {
    en: "We couldn't reach your receipt printer. Your sales are safe. Check that the printer is on and connected, then try again.",
    ar: 'تعذر الوصول إلى طابعة الإيصالات. مبيعاتك محفوظة. تأكد من تشغيل الطابعة واتصالها ثم حاول مرة أخرى.',
  },
  storage: {
    en: 'Your computer is running low on storage. Your sales are saved. Please free up some space to keep SnS working properly.',
    ar: 'مساحة التخزين على الجهاز منخفضة. مبيعاتك محفوظة. يرجى تفريغ بعض المساحة ليبقى SnS يعمل بشكل صحيح.',
  },
  backup: {
    en: "We couldn't complete your backup. Your current sales are still saved. Check that you have enough storage space and try again.",
    ar: 'تعذر إكمال النسخة الاحتياطية. مبيعاتك الحالية محفوظة. تأكد من توفر مساحة كافية ثم حاول مرة أخرى.',
  },
  subscription: {
    en: "We couldn't verify your subscription right now. Your existing local sales remain available. Check your internet connection or contact support.",
    ar: 'تعذر التحقق من اشتراكك الآن. مبيعاتك المحفوظة على الجهاز متاحة. تحقق من اتصال الإنترنت أو تواصل مع الدعم.',
  },
  server: {
    en: "We're having trouble connecting. Please try again.",
    ar: 'نواجه مشكلة في الاتصال. يرجى المحاولة مرة أخرى.',
  },
  local_store: {
    en: 'The store data could not open on this device. Close the app and open it again. If the problem stays, open Settings, then Advanced Settings, and send the diagnostics to support.',
    ar: 'تعذر فتح بيانات المتجر على هذا الجهاز. أغلق التطبيق ثم افتحه مرة أخرى. إذا استمرت المشكلة، افتح الإعدادات ثم الإعدادات المتقدمة وأرسل التشخيص للدعم.',
  },
  busy: {
    en: 'Your request is taking longer than expected. Please try again in a moment.',
    ar: 'يستغرق طلبك وقتاً أطول من المتوقع. يرجى المحاولة بعد قليل.',
  },
  invalid: {
    en: "We couldn't complete this request. Please try again.",
    ar: 'تعذر إكمال هذا الطلب. يرجى المحاولة مرة أخرى.',
  },
  sync: {
    en: 'Some of your latest information is still waiting to be uploaded. Your local POS is working normally.',
    ar: 'بعض معلوماتك الأخيرة بانتظار الإرسال. نقطة البيع المحلية تعمل بشكل طبيعي.',
  },
  permission: {
    en: "You don't have permission to do this. Ask the store owner to allow it.",
    ar: 'لا تملك صلاحية تنفيذ هذا الإجراء. اطلب من صاحب المتجر السماح به.',
  },
  readonly: {
    en: 'This store runs on the SnS PoS Windows app. The online page is for viewing sales only.',
    ar: 'هذا المتجر يعمل على تطبيق SnS PoS لـ Windows. الصفحة الإلكترونية لعرض المبيعات فقط.',
  },
  owner_only: {
    en: 'Only the store owner can see sales on the online page.',
    ar: 'عرض المبيعات في الصفحة الإلكترونية متاح لصاحب المتجر فقط.',
  },
  notfound: {
    en: "We couldn't find that item. It may have been removed. Refresh the page and try again.",
    ar: 'تعذر العثور على هذا العنصر. ربما تم حذفه. حدّث الصفحة وحاول مرة أخرى.',
  },
  rate: {
    en: 'Too many tries. Please wait a moment and try again.',
    ar: 'محاولات كثيرة. يرجى الانتظار قليلاً ثم حاول مرة أخرى.',
  },
  session: {
    en: 'Your sign-in changed or expired. Please sign in again and try once more.',
    ar: 'تغير تسجيل الدخول أو انتهت صلاحيته. سجل الدخول مرة أخرى ثم حاول.',
  },
  approval: {
    en: 'This change needs approval to keep your current sales safe. Send a request from Settings and your provider will review it.',
    ar: 'يحتاج هذا التغيير إلى موافقة للحفاظ على مبيعاتك الحالية. أرسل طلباً من الإعدادات وسيراجعه مزود الخدمة.',
  },
  generic: {
    en: "We couldn't complete this request. Please try again.",
    ar: 'تعذر إكمال هذا الطلب. يرجى المحاولة مرة أخرى.',
  },
};

// Errors where the server text is already simple and useful to a customer.
const KEEP_CODES = new Set([
  'bad_credentials', 'email_required', 'weak_password', 'wrong_email', 'already_setup',
  'name_required', 'duplicate_barcode', 'not_found', 'invalid', 'empty',
]);

const RULES = [
  [/offline|no internet|failed to fetch|networkerror|load failed|network request/i, 'offline'],
  [/sqlite|database is locked|d1_|storage error|transaction|constraint failed/i, 'busy'],
  [/synchroni[sz]ation|sync queue|sync failed/i, 'sync'],
  [/licen[cs]e|subscription|validation failed/i, 'subscription'],
  [/approval/i, 'approval'],
  [/printer|print job/i, 'printer'],
  [/disk|storage space|quota exceeded|storage full/i, 'storage'],
  [/backup/i, 'backup'],
  [/timeout|timed out|aborted|took too long/i, 'busy'],
  [/permission|forbidden|not allowed|unauthorized/i, 'permission'],
  [/http\s*\d{3}|status code|internal server/i, 'server'],
  [/json|unexpected token|syntaxerror|invalid api|response is not/i, 'invalid'],
  [/rate limit|too many/i, 'rate'],
  [/not found|\b404\b/i, 'notfound'],
];

const CODE_TO_KEY = {
  offline: 'offline',
  internet_required: 'internet_required',
  subscription_expired: 'subscription',
  store_inactive: 'subscription',
  not_found: 'notfound',
  feature_disabled: 'permission',
  online_readonly: 'readonly',
  owner_only: 'owner_only',
  permission: 'permission',
  forbidden: 'permission',
  csrf: 'session',
  unauthorized: 'session',
  session_expired: 'session',
  slow_down: 'rate',
  busy: 'rate',
  rate_limited: 'rate',
  approval_required: 'approval',
  printer_failed: 'printer',
  offline_sync: 'sync',
  local_store_failed: 'local_store',
};

const TECHNICAL = /sqlite|database|worker|durable object|json|sql|stack|trace|http \d{3}|status \d{3}|api|endpoint|undefined|null|exception|error:|errno|econn|timeout|csrf|cookie|token|sha-?256|hash|object\b|column|table\b|row \d+|wrangler|cloudflare/i;

export const isTechnicalText = (text) => TECHNICAL.test(String(text ?? ''));

export function friendlyMessage(input, lang = 'en') {
  let code = '';
  let text = '';
  let status = 0;
  if (input && typeof input === 'object') {
    code = String(input.code || '');
    text = String(input.message || input.error?.message || '');
    status = Number(input.status || 0);
  } else {
    text = String(input ?? '');
  }

  const mapped = CODE_TO_KEY[code];
  if (mapped) return pickMessage(MESSAGES[mapped], lang);

  if (!text) {
    if (status === 401 || status === 403) return pickMessage(MESSAGES.permission, lang);
    if (status === 404) return pickMessage(MESSAGES.notfound, lang);
    if (status === 429) return pickMessage(MESSAGES.rate, lang);
    if (status >= 500) return pickMessage(MESSAGES.server, lang);
    return pickMessage(MESSAGES.generic, lang);
  }

  if (KEEP_CODES.has(code) && !isTechnicalText(text) && text.length <= 140) return text;

  for (const [pattern, name] of RULES) {
    if (pattern.test(text)) return pickMessage(MESSAGES[name], lang);
  }

  if (status === 401 || status === 403) return pickMessage(MESSAGES.permission, lang);
  if (status === 404) return pickMessage(MESSAGES.notfound, lang);
  if (status === 429) return pickMessage(MESSAGES.rate, lang);
  if (status >= 500) return pickMessage(MESSAGES.server, lang);

  if (isTechnicalText(text)) return pickMessage(MESSAGES.generic, lang);

  // A short plain message written for people can pass through.
  if (text.length <= 180 && !/[{}\[\]<>]/.test(text)) return text;
  return pickMessage(MESSAGES.generic, lang);
}

// Short label for the always-visible connection status.
export function connectionStatus({ online = true, pending = 0, failed = 0 } = {}, lang = 'en') {
  const bn = lang === 'bn', ur = lang === 'ur';
  if (failed > 0) {
    const en = `${failed} sale${failed === 1 ? '' : 's'} need your review.`;
    const ar = `${failed} عملية بيع تحتاج إلى مراجعتك.`;
    const b = `${failed} টি বিক্রি আপনার পর্যালোচনার অপেক্ষায়।`;
    const u = `${failed} فروخت آپ کے جائزے کی منتظر ہیں۔`;
    return lang === 'ar' ? ar : bn ? b : ur ? u : en;
  }
  if (!online) {
    const en = pending ? `Working offline. ${pending} sale${pending === 1 ? '' : 's'} waiting to sync.` : 'Working offline. You can keep selling.';
    const ar = pending ? `أنت تعمل دون إنترنت. ${pending} عملية بانتظار الإرسال.` : 'أنت تعمل دون إنترنت. يمكنك متابعة البيع.';
    const b = pending ? `অফলাইনে চলছে। ${pending} টি বিক্রি সিঙ্কের অপেক্ষায়।` : 'অফলাইনে চলছে। আপনি বিক্রি চালিয়ে যেতে পারেন।';
    const u = pending ? `آف لائن چل رہا ہے۔ ${pending} فروخت سنک کی منتظر ہیں۔` : 'آف لائن چل رہا ہے۔ آپ فروخت جاری رکھ سکتے ہیں۔';
    return lang === 'ar' ? ar : bn ? b : ur ? u : en;
  }
  if (pending > 0) {
    return lang === 'ar' ? 'جار تحديث لوحة التحكم عبر الإنترنت.' : bn ? 'আপনার অনলাইন ড্যাশবোর্ড হালনাগাদ হচ্ছে।' : ur ? 'آپ کا آن لائن ڈیش بورڈ اپ ڈیٹ ہو رہا ہے۔' : 'Updating your online dashboard.';
  }
  return lang === 'ar' ? 'أنت جاهز للبيع.' : bn ? 'আপনি বিক্রি শুরু করতে প্রস্তুত।' : ur ? 'آپ فروخت شروع کرنے کے لیے تیار ہیں۔' : "You're ready to sell.";
}
