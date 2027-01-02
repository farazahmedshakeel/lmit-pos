// Detect old WebViews that ignore flex gap and mark the page for CSS fallback spacing.
(function () {
  try {
    var row = document.createElement('div');
    row.style.cssText = 'display:flex;flex-direction:row;gap:1px;position:absolute;visibility:hidden;width:0;height:0;overflow:hidden';
    var a = document.createElement('span');
    var b = document.createElement('span');
    a.style.cssText = 'display:block;width:1px;height:1px;flex:none';
    b.style.cssText = 'display:block;width:1px;height:1px;flex:none';
    row.appendChild(a);
    row.appendChild(b);
    document.documentElement.appendChild(row);
    var gap = b.getBoundingClientRect().left - a.getBoundingClientRect().right;
    document.documentElement.removeChild(row);
    if (!(gap > 0.5)) document.documentElement.className += ' no-flex-gap';
  } catch (e) {
    document.documentElement.className += ' no-flex-gap';
  }
})();
// Classic script (no modules) so it still runs if a module fails to load.
// It replaces a blank or endless loading screen with a clear message.
(function () {
  var shown = false;
  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function show(reason) {
    if (shown) return;
    var app = document.getElementById('app');
    if (app && app.children.length) return;
    shown = true;
    var ar = (document.documentElement.lang || '').indexOf('ar') === 0;
    var ua = navigator.userAgent || '';
    var webview = (ua.match(/Chrome\/[\d.]+/) || [''])[0];
    var detail = reason || (ar ? 'لم ينته تحميل التطبيق.' : 'The app did not finish loading.');
    if (app) {
      app.innerHTML = '<div class="login-wrap"><div class="login-box">'
        + '<h1>' + (ar ? 'تعذر تشغيل التطبيق' : 'The app could not start') + '</h1>'
        + '<p class="muted">' + (ar ? 'أغلق التطبيق وافتحه مرة أخرى. إذا استمرت المشكلة فأرسل هذه الرسالة للمطور.' : 'Close the app and open it again. If the problem stays, send this message to the developer.') + '</p>'
        + '<div class="err" style="word-break:break-word">' + escapeHtml(detail) + '</div>'
        + (webview ? '<p class="muted" style="font-size:12px" dir="ltr">' + escapeHtml(webview) + '</p>' : '')
        + '<button class="btn brass" id="boot-retry" style="width:100%">' + (ar ? 'إعادة المحاولة' : 'Try again') + '</button>'
        + '</div></div>';
      var retry = document.getElementById('boot-retry');
      if (retry) retry.addEventListener('click', function () { location.reload(); });
    }
  }
  window.__snsBootGuardShow = show;
  setTimeout(function () { show(''); }, 12000);
  window.addEventListener('error', function (event) {
    var message = event && event.message ? event.message : '';
    if (!message || detailIsResource(message)) return;
    setTimeout(function () { show(message); }, 400);
  });
  function detailIsResource(message) {
    return /^(Script error\.?|Failed to load resource)/i.test(message);
  }
})();
