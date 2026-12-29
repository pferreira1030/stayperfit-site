// Consentimento de cookies: nada de publicidade carrega sem "Aceitar". A escolha pode ser mudada em /cookies ou no rodapé.
(function () {
  var K = 'spf_cookies';
  function get() { try { return localStorage.getItem(K); } catch (e) { return null; } }
  function set(v) { try { localStorage.setItem(K, v); } catch (e) {} }
  function limpar() {
    var h = location.hostname, ds = ['', h, '.' + h, '.' + h.split('.').slice(-2).join('.')];
    ['_fbp', '_fbc'].forEach(function (n) { ds.forEach(function (d) { document.cookie = n + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + (d ? '; domain=' + d : ''); }); });
  }
  function ui() {
    var b = document.getElementById('cookieBanner'); if (b) b.classList.toggle('hidden', !!get());
    var s = document.getElementById('ckEstado'); if (s) s.textContent = get() === 'accepted' ? 'Aceitaste os cookies de publicidade.' : get() === 'rejected' ? 'Recusaste os cookies de publicidade.' : 'Ainda não escolheste. Enquanto não aceitares, não usamos cookies de publicidade.';
  }
  window.acceptCookies = function () { set('accepted'); if (window.spfLoadPixel) window.spfLoadPixel(); ui(); };
  window.rejectCookies = function () { var antes = get(); set('rejected'); limpar(); ui(); if (antes === 'accepted' && window.fbq) location.reload(); };
  window.gerirCookies = function () { var b = document.getElementById('cookieBanner'); if (!b) return; b.classList.remove('hidden'); var x = b.querySelector('button'); if (x) x.focus(); };
  ui();
})();
