(function () {
  try {
    var th = localStorage.getItem('ej_theme');
    if (th === 'light' || th === 'dark') document.documentElement.setAttribute('data-theme', th);
  } catch (e) {}
})();
