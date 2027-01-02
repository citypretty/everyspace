// The address is handed to the estimator as a note kept in this tab only (read once, then deleted), so it is never part of a
// web address: not sent to the server, not saved in the browser's history. The box has no name, so without this script a
// press sends nothing typed. Only when the browser refuses storage does the address travel after the #, which stays in the browser.
document.addEventListener('submit', function (e) {
  if (!e.target || e.target.id !== 'home-form') return;
  e.preventDefault();
  var v = document.getElementById('address').value.trim();
  if (!v) return;
  var note = { address: v };
  try {
    var p = window.everyspacePicked && window.everyspacePicked(v); // set by the module at the end of the page; not there yet on a slow connection
    if (p && isFinite(p.lat) && isFinite(p.lng)) {
      note.lat = Number(Number(p.lat).toFixed(6)); note.lng = Number(Number(p.lng).toFixed(6));
      if (p.precision) note.precision = p.precision;
      if (p.source) note.source = p.source;
    }
  } catch (err) { /* fall back to the address alone */ }
  try { sessionStorage.setItem('everyspace-estimate-address', JSON.stringify(note)); location.href = 'estimate/'; }
  catch (err) { location.href = 'estimate/#' + new URLSearchParams(note).toString().replace(/\+/g, '%20'); }
}, true);
