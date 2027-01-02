import { UI_BN, UI_UR } from './i18n-extra.js';
// Shared print preview overlay. Shows the real print document, then runs the
// caller's print action only after the user presses Print.

let overlay = null;

export function closePrintPreview() {
  if (!overlay) return;
  overlay.remove();
  overlay = null;
  document.removeEventListener('keydown', onKey);
}

function onKey(e) {
  if (e.key === 'Escape') closePrintPreview();
}

export function showPrintPreview({ title, html, lang = 'ar', onPrint, onCancel }) {
  closePrintPreview();
  const ar = lang === 'ar';
  const L = (a, e) => (lang === 'bn' ? (UI_BN[e] || e) : lang === 'ur' ? (UI_UR[e] || e) : (ar ? a : e));
  const safeHtml = String(html || '').replace(/<script[\s\S]*?<\/script>/gi, '');
  const root = document.createElement('div');
  root.className = 'print-preview-back';
  root.dir = ar ? 'rtl' : 'ltr';
  root.innerHTML = `
    <div class="print-preview" role="dialog" aria-modal="true" aria-label="${L('معاينة الطباعة', 'Print preview')}">
      <div class="print-preview-head">
        <h2>${String(title || L('معاينة الطباعة', 'Print preview')).replace(/[<>&]/g, '')}</h2>
        <div class="row">
          <button type="button" class="btn line" data-pp="cancel">${L('إلغاء', 'Cancel')}</button>
          <button type="button" class="btn brass" data-pp="print">${L('طباعة', 'Print')}</button>
        </div>
      </div>
      <div class="print-preview-stage">
        <iframe title="${L('معاينة المستند', 'Document preview')}" sandbox="allow-same-origin"></iframe>
      </div>
      <p class="muted print-preview-hint">${L('راجع المستند ثم اضغط طباعة. الإلغاء لا يطبع ولا يغير أي بيانات.', 'Review the document, then press Print. Cancel prints nothing and changes no data.')}</p>
    </div>`;
  try {
    const frame = root.querySelector('iframe');
    frame.srcdoc = safeHtml;
    document.body.appendChild(root);
    overlay = root;
    document.addEventListener('keydown', onKey);
    root.querySelector('[data-pp="cancel"]').addEventListener('click', () => {
      closePrintPreview();
      if (onCancel) onCancel();
    });
    root.querySelector('[data-pp="print"]').addEventListener('click', () => {
      closePrintPreview();
      if (onPrint) onPrint();
    });
  } catch (e) {
    closePrintPreview();
    // A preview problem must not drop the job silently: ask before printing.
    const ok = window.confirm(L('تعذر عرض المعاينة. هل تريد الطباعة الآن؟', 'The preview could not be shown. Print now?'));
    if (ok && onPrint) onPrint();
    else if (onCancel) onCancel();
  }
}
