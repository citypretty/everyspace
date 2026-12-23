# Connections table
Checked 2026-12-23. The source link for each cell is in the platform's own page (click the name).

How to read it:
- **Calendar in**: the site can read a calendar link from us. **Calendar out**: the site gives a link we can read.
- **partner**: only approved software. **owner CSV**: the owner downloads a file and uploads it to us. **operator export**: only a SpotHero operator account can download it (driveway owner: not confirmed). **†**: not confirmed (page could not be opened on 2026-12-23). **by hand**: the owner does it on the site. **?**: not confirmed.
- "by hand" is our working assumption for normal owner tasks, not a confirmed statement about every site.
- A calendar link shares blocked dates. It does not carry prices or payments.

| Platform | Calendar in | Calendar out | Read bookings | Change bookings | Prices | Availability | Messages | Create listing | Edit listing | Past earnings | Payouts | Webhooks | API | Who can become a partner | Sign-in method | Cost | Delay | Usable by a normal owner without a partnership |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| [Airbnb](airbnb.md) | iCal | iCal | partner | partner | partner | iCal; partner | ? | partner | partner | owner CSV | owner CSV | ? | partner | organisations Airbnb approves | host authorises software | API fee ? | 3 h | calendar links, earnings CSV |
| [Vrbo](vrbo.md) | iCal (max 5) | iCal | owner CSV†; partner | partner | partner | iCal; partner | inquiries: partner | partner | partner | owner CSV | owner CSV | ? | by request | software firms; managers with own system | partner: ?; owner: own login | ? | 20-30 min | calendar links, CSV |
| [Booking.com](booking-com.md) | iCal (eligible) | iCal (eligible) | owner statement†; partner | partner | partner | iCal; partner | partner | content API: partner | partner | owner CSV/XLS† | owner CSV† | ? | partner (new paused) | nobody new for now | owner authorises provider | ? | ? | calendar links, statements |
| [Furnished Finder](furnished-finder.md) | Airbnb/Vrbo only† | ? | ? | ? | by hand | by hand | ? | by hand; partner ? | by hand | ? | ? | ? | property-manager API† | approved property-manager software† | ? | $199/property/year† | ? | list and edit by hand |
| [Zillow](zillow.md) | ? | ? | ? | ? | feed: partner | feed: partner | leads: partner | by hand; feed | by hand; feed | not confirmed† | ? | ? | feed, lead, data (approval) | property managers and their software | ? | feed free; extra listings $9.99/week† | listings up to 24 h* | list by hand |
| [Swimply](swimply.md) | iCal or Cronofy | iCal or Cronofy | iCal blocks only | ? | by hand | iCal | ? | by hand | by hand | ? | Stripe tax form | ? | ? | ? | own login; Stripe | about 20-30% fee | hours to 24 h | calendar links |
| [Peerspace](peerspace.md) | iCal | iCal | iCal blocks; payout CSV | ? | by hand | iCal | ? | by hand | by hand | payout CSV | payout CSV | ? | ? | ? | own login | 20% fee | ? | calendar links, payout CSV |
| [Giggster](giggster.md) | iCal | no iCal | by hand | ? | by hand | iCal in | ? | by hand | by hand | ? | ? | ? | ? | ? | own login | 19% fee | ? | calendar in |
| [Neighbor](neighbor.md) | ? | ? | partner API | ? | by hand | by hand | ? | by hand | by hand | payout history | payout history | ? | partner, read-only | full-reservation or lead-gen partners; terms ? | API token (organization admin) | 4.9% + $0.30 per payout | ? | by hand |
| [SpotHero](spothero.md) | ? | ? | operator export | ? | by hand or Your Spot Rented | control panel | ? | form and review | control panel | operator export | operator export | ? | partner ? | ? | own login | service fee, rate ? | ? | by hand in the panel |

\* Time for a Rental Manager listing to appear: [search excerpt](https://help.zillowrentalmanager.com/hc/en-us/articles/21542731223827-Listing-Data-Overview): not confirmed (page could not be opened on 2026-12-23).

## The Airbnb account connection
Another team owns it. Public facts only: partner software is authorised by the host and can be removed in the host's Privacy settings ([Airbnb help](https://airbnb.com/help/article/2348/what-are-the-ways-i-can-sync-listings-through-my-api-connected-software), read 2026-12-23). No design is proposed here.

## A route through a connectivity provider
A provider such as Channex can connect existing Airbnb, Vrbo and Booking.com listings once we are certified. See [../channex.md](../channex.md) (read 2026-11-29, not re-checked). It costs money and each site's terms still apply. Owner decision.
