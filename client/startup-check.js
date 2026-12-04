// Written for the oldest browsers on purpose: if the app couldn't start, say
// so instead of showing a blank page. (A separate file, not an inline script,
// so the page's Content-Security-Policy can forbid inline scripts.)
window.addEventListener && window.addEventListener("load", function () {
  if (!window.FM_LOADED) document.getElementById("unsupported").hidden = false;
});
