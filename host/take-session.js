// Takes the session out of the address (see auth-urls.js) before anything else on the page loads.
window.__esSession = window.EverySpaceAuthUrls ? window.EverySpaceAuthUrls.takeSession(location, history) : null;
