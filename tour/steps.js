// The demo's screens: small static copies of the real pages (home, estimator, Host Console), filled with made-up data.
// Nothing here is a real control: the screen is inert and hidden from screen readers; `alt` says what each one shows.
// Only features that work on the live site today belong here. The money on the Earnings screen is an example, marked "Sample".
// No style attributes: a strict Content-Security-Policy blocks them, so grid places are data attributes (tour.css).
//   data-target  what the drawn pointer goes to        data-after  what appears once it gets there
//   data-type    text the player types letter by letter

export const SAMPLE = { owner: 'Sam Sample', email: 'sam@example.com', address: '12 Sample St, Los Angeles, CA 90000', street: '12 Sample St' };

const LOGO = '<svg viewBox="0 0 24 24"><path d="M4 4h16v16H4zM4 11h7v9m0-9 4-3 5 4"/></svg>';
const TAB_ICONS = {
  Today: 'M4 5h16v15H4zM4 10h16M8 3v4m8-4v4',
  Calendar: 'M4 5h16v15H4zM4 10h16M10 10v10M15 10v10M4 15h16',
  Listings: 'M3 11 12 4l9 7M6 10v10h12V10',
  Inbox: 'M4 5h16v14H4zM4 13h5l1.5 2h3L15 13h5',
  Money: 'M5 20v-7M12 20V5M19 20v-10M3 20h18',
};

const top = (sub, nav) => `<div class="xs-top"><span class="logo"><i>${LOGO}</i><span class="xs-brand">Everyspace${sub ? ` <span>${sub}</span>` : ''}</span></span>${nav}</div>`;
const siteNav = (current) => `<span class="xs-nav">${['Estimate', 'Host Console'].map((n) => `<span class="xs-pill${n === current ? ' on' : ''}">${n}</span>`).join('')}</span>`;
const hostNav = (current) => `<span class="xs-tabs">${Object.entries(TAB_ICONS).map(([n, d]) => `<span class="xs-tab${n === current ? ' on' : ''}"><svg viewBox="0 0 24 24"><path d="${d}"/></svg>${n}</span>`).join('')}<span class="xs-who">${SAMPLE.owner}</span></span>`;
const site = (key, name) => `<span class="xs-site" data-site="${key}">${name}</span>`;

const LOT = `<svg class="xs-lot" viewBox="0 0 240 190" focusable="false">
  <rect class="lot" x="6" y="6" width="228" height="178" rx="8"/>
  <rect class="house" x="62" y="62" width="112" height="70" rx="4"/><text x="118" y="102">Home</text>
  <rect class="part" x="18" y="18" width="96" height="34" rx="4"/><text x="66" y="40">Backyard</text>
  <rect class="part pool" x="150" y="18" width="70" height="36" rx="14"/><text x="185" y="41">Pool</text>
  <rect class="part" x="18" y="140" width="84" height="34" rx="4"/><text x="60" y="162">Driveway</text>
</svg>`;

function month() {
  // June 2027 starts on a Tuesday. Bars: [site, name, first day, last day]
  const bars = [['airbnb', 'Airbnb', 3, 5], ['vrbo', 'Vrbo', 8, 11], ['airbnb', 'Airbnb', 14, 17], ['booking_com', 'Booking.com', 23, 26]];
  const lead = 2;
  return [0, 1, 2, 3].map((w) => {
    const first = w * 7 - lead + 1;
    const cells = Array.from({ length: 7 }, (_, c) => {
      const d = first + c;
      return `<span class="xs-day${d < 1 ? ' out' : ''}" data-from="${c + 1}">${d < 1 ? '' : d}</span>`;
    }).join('');
    const rowBars = bars.filter(([, , a, b]) => a <= first + 6 && b >= first).map(([k, n, a, b]) => {
      const from = Math.max(a, first) - first + 1, to = Math.min(b, first + 6) - first + 2;
      return `<span class="xs-bar" data-site="${k}" data-from="${from}" data-to="${to}">${n}</span>`;
    }).join('');
    return `<div class="xs-week">${cells}${rowBars}</div>`;
  }).join('');
}

export const STEPS = [
  {
    id: 'address', label: 'Address', title: 'Type your address', ms: 6500, url: 'everyspace',
    caption: 'It’s free, with no sign-up.',
    alt: `Home page. ${SAMPLE.address} is typed in the property address box.`,
    html: () => `${top('', siteNav('Estimate'))}
      <div class="xs-body xs-hero">
        <div>
          <div class="xs-h1">What could your property <em>earn?</em></div>
          <p class="xs-lede">See what’s on your property and explore the ways it could earn.</p>
          <div class="xs-label">Property address</div>
          <div class="xs-entry"><span class="xs-input typed"><span data-type="${SAMPLE.address}">${SAMPLE.address}</span></span><span class="btn primary" data-target>Find my property</span></div>
          <p class="xs-note">Free, with no sign-up.</p>
          <p class="xs-note xs-after" data-after>Looking up your property…</p>
        </div>
        ${LOT}
      </div>`,
  },
  {
    id: 'spaces', label: 'Spaces', title: 'Check your spaces', ms: 6000, url: 'everyspace / estimate',
    caption: 'Check what we found. Fix anything that’s wrong.',
    alt: `The property page for ${SAMPLE.street}: lot size, pool, garage, parking and bedrooms, each one editable.`,
    html: () => `${top('Income estimator', siteNav('Estimate'))}
      <div class="xs-body">
        <div class="card">
          <div class="xs-h2">${SAMPLE.street}</div>
          <p class="xs-note">Type over any number that is not right.</p>
          <div class="xs-facts">
            ${[['Lot size', '6,500 sq ft'], ['Bedrooms', '3'], ['Pool', 'Yes'], ['Garage', 'Yes'], ['Parking spaces', '2']]
    .map(([k, v]) => `<div class="xs-fact"><span>${k}</span><span class="xs-input">${v}</span></div>`).join('')}
          </div>
          <span class="btn primary xs-wide" data-target>Next: see what it could earn</span>
        </div>
      </div>`,
  },
  {
    id: 'estimate', label: 'Estimate', title: 'See what it could earn', ms: 7000, url: 'everyspace / estimate',
    caption: 'See what your spaces could earn, as a range.',
    alt: 'What your property could earn. Sample ranges a year: pool $2,000 to $4,500, driveway parking $900 to $2,200, spare room $5,000 to $9,000. A planning estimate, not a promise.',
    html: () => `${top('Income estimator', siteNav('Estimate'))}
      <div class="xs-body">
        <div class="xs-h2">What your property could earn</div>
        <p class="xs-note">${SAMPLE.street} · a planning estimate, not a promise</p>
        <div class="xs-ideas">
          ${[['Spare room', '$5,000 to $9,000'], ['Pool by the hour', '$2,000 to $4,500'], ['Driveway parking', '$900 to $2,200']]
    .map(([k, v]) => `<div class="card xs-idea"><div class="xs-h3">${k} <span class="chip">Sample</span></div><p>About <strong>${v}</strong> a year</p></div>`).join('')}
        </div>
        <div class="card xs-handoff"><div class="xs-h3">Ready to rent some of this out?</div><span class="btn primary" data-target>Add this property to my Host Console</span></div>
      </div>`,
  },
  {
    id: 'signin', label: 'Sign in', title: 'Sign in to your Host Console', ms: 6000, url: 'everyspace / host',
    caption: 'Sign in to keep your places and bookings together.',
    alt: `The Host Console sign-in screen. ${SAMPLE.email} is typed in, the password is hidden, and the pointer goes to Sign in.`,
    html: () => `${top('', '<span class="xs-nav"><span class="xs-pill on">Estimate</span></span>')}
      <div class="xs-body xs-auth">
        <div class="card xs-form">
          <div class="xs-h2">Sign in</div>
          <p class="xs-note">Run Airbnb, Vrbo and every other site from one place, with no double bookings.</p>
          <div class="xs-label">Email</div><span class="xs-input typed"><span data-type="${SAMPLE.email}">${SAMPLE.email}</span></span>
          <div class="xs-label">Password</div><span class="xs-input">••••••••••</span>
          <span class="btn primary xs-wide" data-target>Sign in</span>
          <p class="xs-note xs-after" data-after>Loading…</p>
        </div>
      </div>`,
  },
  {
    id: 'calendar', label: 'Calendar', title: 'One calendar for every site', ms: 6000, url: 'everyspace / host',
    caption: 'Bookings from several sites land in one calendar.',
    alt: 'Host Console calendar for June: Airbnb, Vrbo and Booking.com bookings in one month view of the guest room.',
    html: () => `${top('Host', hostNav('Calendar'))}
      <div class="xs-body">
        <div class="xs-row"><div class="xs-h2">Calendar</div><span class="btn" data-target>Sync now</span></div>
        <p class="xs-note">Guest room, ${SAMPLE.street} · June 2027. Sites re-read links every few hours.</p>
        <div class="xs-cal"><div class="xs-wds">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<span>${d}</span>`).join('')}</div>${month()}</div>
        <p class="xs-after callout ok" data-after>Synced 3 calendars.</p>
      </div>`,
  },
  {
    id: 'clash', label: 'Clash avoided', title: 'A double booking is caught', ms: 7000, url: 'everyspace / host',
    caption: 'Vrbo asks for nights Airbnb already booked. We say decline.',
    alt: 'A Vrbo request for June 14 to 17 is added. Airbnb already booked those nights, so Everyspace says to decline the Vrbo request.',
    html: () => `${top('Host', hostNav('Inbox'))}
      <div class="xs-body">
        <div class="card">
          <div class="xs-h3">New request</div>
          <div class="xs-req">${site('vrbo', 'Vrbo')}<span>Guest room, ${SAMPLE.street} · Jun 14 to 17</span></div>
          <span class="btn primary" data-target>Hold dates &amp; check</span>
        </div>
        <div class="callout bad xs-after" data-after><div class="xs-h3">Decline this request</div>
          <p>Those dates are already taken. Turn the request down on Vrbo.</p></div>
        <p class="xs-note">You accept or decline on the site itself.</p>
      </div>`,
  },
  {
    id: 'booking', label: 'Booking', title: 'Close the dates, then accept', ms: 6500, url: 'everyspace / host',
    caption: 'Close those nights on Airbnb. Then it says “Safe to accept.”',
    alt: 'A Vrbo request for June 19 to 21. Everyspace says to close those dates on Airbnb first. After checking again, it says safe to accept.',
    html: () => `${top('Host', hostNav('Inbox'))}
      <div class="xs-body">
        <div class="callout warn"><div class="xs-h3">Close the dates first</div>
          <div class="xs-req">${site('vrbo', 'Vrbo')}<span>Guest room, ${SAMPLE.street} · Jun 19 to 21</span></div>
          <p>On Airbnb, close Jun 19 to 21. Then check again.</p>
          <span class="btn primary xs-go" data-target>I closed them. Check again</span></div>
        <div class="callout ok xs-after" data-after><div class="xs-h3">Safe to accept</div>
          <p>Go to Vrbo and accept the request.</p></div>
        <p class="xs-note">Everyspace never accepts a booking for you.</p>
      </div>`,
  },
  {
    id: 'earnings', label: 'Earnings', title: 'See what you keep', ms: 6500, url: 'everyspace / host',
    caption: 'Enter payouts and costs. See what you keep by month.',
    alt: 'Money, Earnings, with sample figures for one month the owner entered: gross $1,200, site fees $36, cleaning and tax passed on $90, expenses $60, net $1,014.',
    html: () => `${top('Host', hostNav('Money'))}
      <div class="xs-body">
        <div class="xs-row"><div class="xs-h2">Money</div><span class="xs-seg"><span class="on">Earnings</span><span>Expenses</span><span>Prices</span></span></div>
        <p class="xs-note">From your own entries. Nothing is estimated.</p>
        <span class="btn primary xs-go" data-target>Add a payout</span>
        <div class="xs-row"><div class="xs-h3">June 2027</div><span class="chip">Sample</span></div>
        <div class="xs-kpis">
          ${[['Gross', '$1,200'], ['Site fees', '$36'], ['Cleaning and tax passed on', '$90'], ['Your expenses', '$60'], ['Net', '$1,014']]
    .map(([k, v]) => `<div class="xs-kpi"><span>${k}</span><strong>${v}</strong></div>`).join('')}
        </div>
      </div>`,
  },
];
