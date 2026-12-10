// Theme before first paint, for pages whose CSP blocks inline scripts
// (tos/, privacy/). The same logic as the inline init in the <head> of
// index.html and profile/: a stored Light/Dark wins, a retired value shows
// Light, nothing stored follows the device. Load it synchronously in <head>.
(function(){var t=null;try{t=localStorage.getItem('bendbsn_theme')}catch(e){}if(t!=='light'&&t!=='dark')t=(t==null&&window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches)?'dark':'light';document.documentElement.setAttribute('data-theme',t)})();
