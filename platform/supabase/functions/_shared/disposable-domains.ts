// Throwaway-email services: addresses that vanish after a few minutes.
// Source:   https://github.com/disposable-email-domains/disposable-email-domains (disposable_email_blocklist.conf)
// Pinned:   commit 5ce4fd9195ceb06aa0373f04d96f3542be626260, read 2026-12-23
// License:  CC0 1.0 (public domain dedication)
// This is a hand-picked part (the well-known services) of about 12,700 domains; every entry here is in that file.
// Forwarding and private-alias services that people keep for years were left out on purpose, so real people are not refused.
// The sign-up hook reads the same list from the table signup_guard.disposable_domains; a test keeps the two equal.
const LIST = `
0-mail.com 0815.ru 0clickemail.com 0wnd.net 10mail.com 10mail.org 10mail.xyz 10minemail.com 10minutemail.co.uk
10minutemail.com 10minutemail.de 10minutemail.net 10minutemail.pro 10minutemail.us 1ce.us 1secmail.com 1secmail.net
1secmail.org 20mail.it 20minutemail.com 20minutemail.it 30minutemail.com altmails.com anonbox.net anonymbox.com
antispam.de any.pink armyspy.com binkmail.com bobmail.info bugfoo.com bugmenot.com bumpymail.com byom.de chammy.info
chitthi.in courriel.fr.nf crazymailing.com cuvox.de dayrep.com dcctb.com deadaddress.com despam.it devnullmail.com
discard.cf discard.email discard.ga discard.gq discard.ml discard.tk discardmail.com discardmail.de dispomail.eu
disposable-email.ml disposableaddress.com disposableemailaddresses.com disposableinbox.com dispose.it dispostable.com
dodgeit.com dodgit.com dontreg.com dontsendmespam.de drdrb.com drdrb.net dropmail.me dump-email.info dumpmail.de
easytrashmail.com einrot.com email-fake.com email60.com emailfake.com emailias.com emailigo.de emailinfive.com
emailisvalid.com emailmiser.com emailna.co emailondeck.com emailsensei.com emailtemporanea.com emailtemporanea.net
emailtemporario.com.br emailthe.net emailtmp.com emailto.de emailwarden.com emailxfer.com emlhub.com emlpro.com
emltmp.com esiix.com eyepaste.com fake-box.com fakeinbox.cf fakeinbox.com fakeinbox.ga fakeinbox.info fakeinbox.ml
fakeinbox.tk fakemail.fr fakemail.net fakemailgenerator.com fakemailz.com fastacura.com fexbox.org fexpost.com
fextemp.com filzmail.com fleckens.hu fudgerub.com generator.email getairmail.com getnada.com getonemail.com
getonemail.net great-host.in grr.la guerrillamail.biz guerrillamail.com guerrillamail.de guerrillamail.info
guerrillamail.net guerrillamail.org guerrillamailblock.com gufum.com gustr.com harakirimail.com hatespam.org
hidemail.de ieatspam.eu ieatspam.info imails.info inboxalias.com inboxbear.com inboxkitten.com incognitomail.com
incognitomail.net incognitomail.org instant-mail.de ipoo.org irish2me.com jetable.com jetable.fr.nf jetable.net
jetable.org jetable.pp.ua jourrapide.com kasmail.com killmail.com killmail.net klzlk.com kurzepost.de laafd.com
letthemeatspam.com linshiyouxiang.net lookugly.com lroid.com lyricspad.net mail-temporaire.com mail-temporaire.fr
mail4trash.com mailbidon.com mailbiz.biz mailblocks.com mailbox.in.ua mailbucket.org mailcat.biz mailcatch.com
mailde.de mailde.info maildrop.cc maileater.com mailed.ro mailexpire.com mailforspam.com mailfreeonline.com
mailimate.com mailin8r.com mailinater.com mailinator.com mailinator.net mailinator.org mailinator2.com mailismagic.com
mailme.lv mailme24.com mailmenot.io mailmetrash.com mailmoat.com mailnesia.com mailnull.com mailpoof.com mailsac.com
mailscrap.com mailshell.com mailslapping.com mailslurp.com mailtemp.info mailtemporaire.com mailtemporaire.fr
mailto.plus mailtothis.com mailtrash.net mailtrix.net mailtv.net mailzilla.com mailzilla.org meltmail.com merepost.com
mintemail.com minuteinbox.com moakt.cc moakt.co moakt.com moakt.ws mohmal.com mohmal.im mohmal.in mohmal.tech
moncourrier.fr.nf monemail.fr.nf monmail.fr.nf mt2009.com mt2014.com mt2015.com muellmail.com mytemp.email
mytempemail.com mytempmail.com mytrashmail.com nada.email nada.ltd no-spam.ws nobulk.com noclickemail.com nospam4.us
nospamfor.us notmailinator.com notsharingmy.info nowmymail.com objectmail.com obobbo.com oneoffemail.com
onewaymail.com owlpic.com pjjkp.com pokemail.net pookmail.com proxymail.eu putthisinyourspamdatabase.com
quickinbox.com reallymymail.com rhyta.com rmqkr.net rover.info rtrtr.com safersignup.de safetymail.info
selfdestructingmail.com sendspamhere.com sharklasers.com shieldemail.com shortmail.net smailpro.com sofort-mail.de
sogetthis.com soodonims.com spam.la spam.org.es spam.su spam4.me spamavert.com spambob.com spambob.net spambob.org
spambog.com spambog.de spambog.ru spambox.info spambox.us spamcero.com spamcorptastic.com spamcowboy.com spamday.com
spamfree24.com spamfree24.de spamfree24.eu spamfree24.org spamherelots.com spamhole.com spamify.com spaml.com spaml.de
spamobox.com spamslicer.com spamspot.com spamstack.net spamthis.co.uk spamtrail.com supergreatmail.com superrito.com
suremail.info tafmail.com teleworm.us temp-mail.com temp-mail.de temp-mail.org temp-mail.ru tempail.com tempemail.biz
tempemail.co.za tempemail.com tempemail.net tempinbox.co.uk tempinbox.com tempmail.co tempmail.de tempmail.eu
tempmail.it tempmail.us tempmail2.com tempmailer.com tempmailer.de tempmailo.com tempomail.fr temporarily.de
temporaryemail.net temporaryemail.us temporaryinbox.com temporarymailaddress.com tempr.email tempthe.net
thankyou2010.com thisisnotmyrealemail.com throwam.com throwawayemailaddress.com throwawaymail.com tmail.ws
tmailinator.com tmpbox.net tmpeml.com tmpmail.net tmpmail.org tradermail.info trash-mail.at trash-mail.cf
trash-mail.com trash-mail.de trash-mail.ga trash-mail.gq trash-mail.ml trash-mail.tk trash2009.com trashdevil.com
trashdevil.de trashmail.at trashmail.com trashmail.de trashmail.io trashmail.me trashmail.net trashmail.org
trashmail.ws trashmailer.com trashymail.com trashymail.net trbvm.com txcct.com tyldd.com veryrealemail.com vjuum.com
vomoto.com vusra.com wegwerf-email.de wegwerf-email.net wegwerf-emails.de wegwerfadresse.de wegwerfemail.com
wegwerfemail.de wegwerfmail.de wegwerfmail.net wegwerfmail.org wegwerpmailadres.nl wh4f.org whyspam.me
willselfdestruct.com wuzupmail.net wwjmp.com xagloo.com xemaps.com xents.com xmaily.com xojxe.com yep.it yoggm.com
yopmail.com yopmail.fr yopmail.net yuurok.com zehnminutenmail.de zetmail.com zipcatfish.com zippymail.info zoemail.net
zoemail.org
`;

export const DISPOSABLE_DOMAINS: ReadonlySet<string> = new Set(LIST.trim().split(/\s+/));

/** True for a throwaway domain or any subdomain of one ("x.mailinator.com"). Takes an address or a bare domain. */
export function isDisposable(emailOrDomain: string): boolean {
  const parts = emailOrDomain.trim().toLowerCase().split('@').pop()!.split('.');
  return parts.some((_, i) => DISPOSABLE_DOMAINS.has(parts.slice(i).join('.')));
}
