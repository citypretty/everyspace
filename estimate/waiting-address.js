// Runs after app.js: looks up the waiting address as if the button had been pressed, with a chosen suggestion's coordinates.
import { setPickedLocation } from './address-suggest.js';
import { keptSearch } from '../core/url-switches.js';
const note = window.__esAddress;
delete window.__esAddress;
if (note) {
  history.replaceState(null, '', location.pathname + keptSearch(location.search)); // only the page switches stay, as for any arriving address
  const input = document.getElementById('address');
  const text = String(note.address).trim().slice(0, input.maxLength);
  input.value = text;
  if (note.lat != null && note.lng != null) setPickedLocation({ text, lat: Number(note.lat), lng: Number(note.lng), precision: note.precision, source: note.source });
  if (text) document.getElementById('address-form').requestSubmit();
}
