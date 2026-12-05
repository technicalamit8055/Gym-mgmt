import { issueMemberToken } from './auth.js';
import { all, get, run, tx } from './db.js';
import { HttpError, badRequest, conflict, notFound } from './errors.js';
import { emailEnabled, sendEmail } from './mailer.js';
import { membershipPrice } from './memberships.js';
import { assertSetupCode, checkPassword, issueSetupCode, maskEmail, maskPhone } from './memberPasswords.js';
import { attachPurchasesToAccount } from './monetization.js';
import { createRequest, getPaymentSettings, onlinePaymentsLive, paySheet } from './onlinePayments.js';
import {
  accountTrials,
  existingGymStore,
  gymLinkOf,
  inPersonalSpace,
  inStore,
  linkGymMember,
  phoneKey,
  recordGymTrial,
} from './personal.js';
import { alertTrialBooked } from './staffAlerts.js';
import { findTenantBySlug, isValidSlug } from './tenants.js';
import {
  appendNote,
  deskSettings,
  issueTrialPass,
  memberWithPhone,
  openLeadForPhone,
  openTrialDates,
  passView,
  sendTrialPass,
  trialEligibility,
  trialQrSvg,
} from './trialPasses.js';
import { dateLabel } from './waChat.js';
import { today } from './validate.js';
import { moduleEnabled } from './verticals.js';
import { sendWhatsAppMessage, whatsappReady } from './whatsapp.js';
import { MEMBER_SELECT, nextMemberCode, publicMember } from './routes/members.js';

/**
 * A GymVym personal account meeting a partner gym, without a trip to the
 * front desk. From the gym finder's preview of one gym, the account can:
 *
 * - link a membership it already has there, once it proves the gym login is
 *   its own — a code sent to the phone or email on that membership, or that
 *   login's password — so nobody can claim someone else's membership;
 * - book a free trial pass under the gym's own trial rules, and show its QR
 *   at the desk straight away;
 * - pick a plan and join, paying the gym's UPI ID; the desk's confirmation is
 *   what creates the membership, as for every online payment.
 *
 * Leaving again is disconnectGym in src/personal.js. Everything here runs
 * from a personal-space request and enters the gym's database for the part
 * that is the gym's; the routes are in src/routes/gymConnect.js.
 */

const gymNotFound = () => new HttpError(404, 'No gym found — check the code or QR on the poster at your gym', { code: 'gym_not_found' });

/**
 * The gym behind a slug, if a GymVym account can deal with it: a gym (not an
 * institute or study hall) that is not cancelled and whose database exists.
 * `open` is false while its own subscription has lapsed: the gym can be
 * left, and a membership there linked, but it takes no trials or joiners.
 */
export function partnerGym(slug) {
  const value = String(slug ?? '').toLowerCase();
  if (!isValidSlug(value) || value === 'personal') throw gymNotFound();
  const tenant = findTenantBySlug(value);
  if (!tenant || tenant.status === 'cancelled' || (tenant.business_type || 'gym') !== 'gym') throw gymNotFound();
  const store = existingGymStore(value);
  if (!store) throw gymNotFound();
  return {
    slug: value,
    tenant,
    store,
    name: tenant.gym_name ?? tenant.display_name,
    open: tenant.status === 'trial' || tenant.status === 'active',
  };
}

const assertOpen = (gym) => {
  if (!gym.open) {
    throw conflict(`${gym.name} is not taking new members in the app right now — contact the gym`, { code: 'gym_unavailable' });
  }
};

/* ── The preview ─────────────────────────────────────────────────────── */

/** Plans a visitor may join, cheapest first, priced the way a sale prices them. */
function plansOnSale() {
  return all('SELECT * FROM plans WHERE active = 1 ORDER BY price, duration_days, id').map((plan) => {
    const session = plan.session_id != null ? get('SELECT * FROM sessions WHERE id = ?', [plan.session_id]) : null;
    return {
      id: plan.id,
      name: plan.name,
      description: plan.description || null,
      price: membershipPrice(plan, session),
      duration_days: plan.duration_days,
      sessions: plan.sessions ?? null,
      includes_tracker: Boolean(plan.includes_fitness_addon),
    };
  });
}

const trialsOffered = (settings) => moduleEnabled('trials') && Boolean(settings?.trial_enabled);

/**
 * What the finder's preview shows about a gym beyond its name and address:
 * contact details, the plans on sale, whether it gives free trials (and on
 * which days) and whether it takes payment in the app. Public — nothing a
 * visitor to the gym's front desk would not be told.
 */
export function gymOffer(gym) {
  return inStore(gym.store, () => {
    const s = deskSettings() ?? {};
    const plans = plansOnSale();
    const trial = gym.open && trialsOffered(s);
    const pay = getPaymentSettings();
    return {
      open: gym.open,
      tagline: gym.tenant.tagline || null,
      currency: gym.tenant.currency || 'INR',
      opening_hours: s.opening_hours || null,
      phone: s.gym_phone || null,
      maps_url: s.maps_url || null,
      plans,
      trial: trial
        ? {
            available: true,
            days: s.trial_days,
            visits: Math.min(s.trial_visits, s.trial_days),
            dates: openTrialDates().map(({ date, day, spots_left: spots }) => ({ date, day, spots_left: spots ?? null })),
          }
        : { available: false },
      join: {
        available: gym.open && onlinePaymentsLive(pay) && plans.length > 0,
        payee_name: pay.payee_name || gym.name,
      },
      link: { code: whatsappReady(gym.slug) || emailEnabled() },
    };
  });
}

/* ── Signing in as the gym member ─────────────────────────────────────── */

/**
 * A session for the account's member at a gym, so the app opens that gym
 * already signed in. Only ever for a member linked to this account.
 */
export function gymMemberSession(gym, account, gymMemberId, { userAgent = null, deviceName = null } = {}) {
  return inStore(gym.store, () => {
    const member = get('SELECT * FROM members WHERE id = ?', [gymMemberId]);
    if (!member || member.account_deleted_at || member.account_id !== account.id) {
      throw conflict(`This account is no longer linked to ${gym.name}`, { code: 'not_linked' });
    }
    run("UPDATE members SET last_portal_login = datetime('now') WHERE id = ?", [member.id]);
    return {
      token: issueMemberToken(member, gym.slug, { userAgent, deviceName }),
      member: publicMember(get(`${MEMBER_SELECT} WHERE m.id = ?`, [member.id])),
    };
  });
}

/* ── Linking a membership the account already has ─────────────────────── */

/**
 * The gym member a link request names, by member ID or phone, the way the
 * gym's own sign-in finds them. `find` is that lookup (findMemberByIdentifier
 * in routes/portal.js), run inside the gym.
 */
function memberToLink(gym, identifier, find) {
  const member = inStore(gym.store, () => find(String(identifier ?? '').trim()));
  if (!member) {
    throw notFound(`${gym.name} has no member with that phone number or member ID`, { code: 'member_not_found' });
  }
  return member;
}

/**
 * Sends a 6-digit code to the phone (on the gym's WhatsApp) or email on the
 * membership being linked. Only the person holding that phone or inbox can
 * read it, so knowing someone's member ID is not enough to claim them.
 */
export async function sendLinkCode(gym, identifier, find) {
  const member = memberToLink(gym, identifier, find);
  const viaWhatsApp = Boolean(member.phone) && whatsappReady(gym.slug);
  const viaEmail = !viaWhatsApp && Boolean(member.email) && emailEnabled();
  if (!viaWhatsApp && !viaEmail) {
    throw badRequest(`We can't send a code for this membership — use your ${gym.name} app password instead`, { reason: 'code_unavailable' });
  }
  return inStore(gym.store, async () => {
    const { code, expires_in_minutes: minutes } = issueSetupCode(member.id);
    const text = `${code} is your code to link your ${gym.name} membership to GymVym. It works for ${minutes} minutes. If you didn't ask for it, ignore this message.`;
    try {
      if (viaWhatsApp) {
        await sendWhatsAppMessage({ phone: member.phone, message: text, type: 'custom', memberId: member.id, slug: gym.slug });
      } else {
        await sendEmail({ to: member.email, fromName: gym.name, subject: `${code} is your GymVym link code`, text });
      }
    } catch (err) {
      // A code nobody received must not block asking again for a minute.
      run('DELETE FROM member_password_codes WHERE member_id = ?', [member.id]);
      throw err;
    }
    return viaWhatsApp
      ? { sent: true, channel: 'whatsapp', hint: maskPhone(member.phone), expires_in_minutes: minutes }
      : { sent: true, channel: 'email', hint: maskEmail(member.email), expires_in_minutes: minutes };
  });
}

/**
 * Proves the account holder owns the gym login (code or password), then
 * links it and moves that login's history into the account. Throws a 400
 * on a wrong code or password, which the caller counts against its limiter.
 */
export function linkMembership(gym, account, { identifier, code, password }, find) {
  const member = memberToLink(gym, identifier, find);
  inStore(gym.store, () => {
    if (code) {
      assertSetupCode(member.id, code);
      run('DELETE FROM member_password_codes WHERE member_id = ?', [member.id]); // spent
    } else if (!checkPassword(member, password)) {
      throw badRequest('That password is not right for this membership', { password: 'does not match', reason: 'wrong_password' });
    }
  });
  if (member.account_id === account.id) return { member, moved: {}, already: true };
  if (member.account_id) {
    throw conflict('This membership is already linked to another GymVym account', { code: 'linked_elsewhere' });
  }
  const moved = inStore(gym.store, () => linkGymMember({ gymMemberId: member.id, accountId: account.id, gymName: gym.name }));
  // Orders and add-on purchases made at this gym follow the account too.
  attachPurchasesToAccount(gym.slug, member.id, account.id);
  return { member, moved, already: false };
}

/* ── A free trial pass ───────────────────────────────────────────────── */

/** Refusals in the account holder's own terms: never another member's name,
 * which is what the desk's wording carries. */
function trialRefusal(code, gym, eligibility = {}) {
  const reason = {
    no_phone: 'Add a 10-digit mobile number to your profile to book a trial — the pass is checked against it at the desk.',
    member: `Your number is already a member at ${gym.name}. Link your membership instead.`,
    cooldown: `Your number already had a free trial at ${gym.name}${eligibility.eligible_from ? ` — you can book again from ${dateLabel(eligibility.eligible_from)}` : ''}.`,
    full: 'Every trial spot that day is taken — pick another day.',
    too_far: 'Pick one of the days shown.',
    past: 'Pick one of the days shown.',
    bad_date: 'Pick one of the days shown.',
    already_issued: `Your number already has a free trial pass at ${gym.name}. Ask the front desk to send it again.`,
    no_name: 'Add your name to your profile to book a trial.',
  }[code];
  return conflict(reason ?? eligibility.reason ?? 'A trial pass could not be booked', { code });
}

/** The account's trial pass at a gym as the app shows it, QR included, read
 * live from the gym (visits used, revoked). Null when it has none. */
export async function trialPassFor(gym, accountId) {
  const [latest] = inPersonalSpace(() => accountTrials(accountId, gym.slug));
  if (!latest) return null;
  const pass = inStore(gym.store, () => {
    const row = get('SELECT * FROM trial_passes WHERE id = ? AND code = ?', [latest.pass_id, latest.code]);
    return row ? passView(row) : null;
  });
  if (!pass) return null;
  return { ...publicPass(pass), svg: await trialQrSvg(pass.code) };
}

const publicPass = (pass) => ({
  id: pass.id,
  code: pass.code,
  payload: pass.payload,
  valid_from: pass.valid_from,
  valid_until: pass.valid_until,
  visits_allowed: pass.visits_allowed,
  visits_used: pass.visits_used,
  visits_left: pass.visits_left,
  state: pass.state,
});

/**
 * Books a free trial pass for the account under the gym's own rules (one per
 * number per cooldown, the daily cap, the booking window), on the account's
 * name and phone. The gym sees a lead with a pass, as if the desk had issued
 * it, and is alerted. Asking again while the pass is still usable returns it.
 */
export async function bookTrial(gym, account, { startOn = null } = {}) {
  assertOpen(gym);
  const name = [account.first_name, account.last_name].filter(Boolean).join(' ').trim();
  const key = phoneKey(account.phone);
  const own = new Set(inPersonalSpace(() => accountTrials(account.id, gym.slug)).map((t) => t.pass_id));

  const result = inStore(gym.store, () => {
    const s = deskSettings();
    if (!trialsOffered(s)) throw conflict(`${gym.name} is not offering free trials in the app`, { code: 'trials_off' });
    if (!key) throw trialRefusal('no_phone', gym);
    const start = startOn || today();
    return tx(() => {
      let lead = openLeadForPhone(key);
      if (lead) {
        const open = get("SELECT * FROM trial_passes WHERE lead_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1", [lead.id]);
        if (open && ['upcoming', 'active'].includes(passView(open).state)) {
          // Booked from this account already: show it again. Otherwise it is
          // someone's pass on this number, and stays theirs.
          if (own.has(open.id)) return { pass: passView(open), created: false };
          throw trialRefusal('already_issued', gym);
        }
      }
      if (memberWithPhone(key)) throw trialRefusal('member', gym);
      const eligibility = trialEligibility(key, { startOn: start });
      if (!eligibility.ok) throw trialRefusal(eligibility.code, gym, eligibility);

      const line = `Booked a free trial in the GymVym app (account ${account.code}).`;
      if (lead) {
        run("UPDATE gym_leads SET name = COALESCE(name, ?), notes = ?, updated_at = datetime('now') WHERE id = ?", [
          name,
          appendNote(lead.notes, line, { by: 'GymVym' }),
          lead.id,
        ]);
      } else {
        const info = run("INSERT INTO gym_leads (name, phone, source, notes) VALUES (?, ?, 'other', ?)", [
          name,
          String(account.phone).trim().slice(0, 30),
          appendNote(null, line, { by: 'GymVym' }),
        ]);
        lead = { id: Number(info.lastInsertRowid) };
      }
      lead = get('SELECT * FROM gym_leads WHERE id = ?', [lead.id]);
      const issued = issueTrialPass(lead, { startOn: start });
      if (!issued.ok) throw trialRefusal(issued.code, gym, issued);
      return { pass: issued.pass, created: issued.created, name: lead.name || name };
    });
  });

  if (result.created) {
    inPersonalSpace(() => recordGymTrial(account.id, { slug: gym.slug, gymName: gym.name, pass: result.pass }));
    inStore(gym.store, () => {
      alertTrialBooked({ id: result.pass.id, name: result.name, when: dateLabel(result.pass.valid_from), by: 'in the GymVym app' });
    });
  }
  let sent = false;
  if (result.created && whatsappReady(gym.slug)) {
    // The pass is on their screen either way; WhatsApp is a copy to keep.
    sent = await inStore(gym.store, () => sendTrialPass(result.pass.id, { gymName: gym.name, author: 'staff', userName: 'GymVym app' })).catch(
      (err) => {
        if (!(err instanceof HttpError)) console.error('[gymConnect] sending the trial pass failed:', err.message);
        return false;
      },
    );
  }
  return {
    created: result.created,
    pass: { ...publicPass(result.pass), svg: await trialQrSvg(result.pass.code) },
    sent_on_whatsapp: Boolean(sent),
  };
}

/* ── Joining online ──────────────────────────────────────────────────── */

/**
 * Joins the gym on a plan, paid to the gym's UPI ID. A new member is made
 * from the account (name, phone, email; the same password signs in at the
 * gym), linked to the account at once — there is no history to move — and
 * handed a pay sheet for the plan. Nothing is granted until the desk confirms
 * the payment, exactly as for a member renewing in the app.
 *
 * An account already linked at this gym simply buys the plan. A number or
 * email already on the gym's roster must link that membership instead, so
 * nobody is joined twice.
 */
export async function joinGym(gym, account, { planId }) {
  assertOpen(gym);
  const link = inPersonalSpace(() => gymLinkOf(account.id, gym.slug));
  const key = phoneKey(account.phone);

  const memberId = inStore(gym.store, () => {
    if (!onlinePaymentsLive()) {
      throw conflict(`${gym.name} does not take payments in the app — join at the front desk`, { code: 'online_off' });
    }
    const plan = get('SELECT id, active FROM plans WHERE id = ?', [planId]);
    if (!plan || !plan.active) throw notFound('That plan is not on sale', { code: 'plan_unavailable' });
    if (link) {
      const linked = get('SELECT id, account_id, account_deleted_at FROM members WHERE id = ?', [link.gym_member_id]);
      if (linked && !linked.account_deleted_at && linked.account_id === account.id) return linked.id;
    }
    if (!key) throw badRequest('Add a 10-digit mobile number to your profile to join', { code: 'no_phone' });
    const email = account.email ? String(account.email).toLowerCase() : null;
    if (memberWithPhone(key) || (email && get('SELECT 1 FROM members WHERE lower(email) = ?', [email]))) {
      throw conflict(`You're already a member at ${gym.name} — link your membership first`, { code: 'member_exists' });
    }
    return tx(() => {
      const id = Number(
        run(
          `INSERT INTO members (code, first_name, last_name, phone, email, gender, date_of_birth, joined_on)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            nextMemberCode(),
            account.first_name,
            account.last_name || '',
            String(account.phone).trim(),
            email,
            account.gender || null,
            account.date_of_birth || null,
            today(),
          ],
        ).lastInsertRowid,
      );
      // The GymVym password signs in at the gym too: one password to remember.
      if (account.portal_password_hash) {
        run("UPDATE members SET portal_password_hash = ?, portal_password_set_at = datetime('now') WHERE id = ?", [account.portal_password_hash, id]);
      }
      // A trial visitor joining: the desk's lead becomes this member.
      const lead = openLeadForPhone(key);
      if (lead) {
        run(
          `UPDATE gym_leads SET status = 'converted', member_id = ?, converted_on = ?, follow_up_on = NULL, notes = ?, updated_at = datetime('now') WHERE id = ?`,
          [id, today(), appendNote(lead.notes, 'Joined online in the GymVym app.', { by: 'GymVym' }), lead.id],
        );
      }
      return id;
    });
  });

  if (!link || link.gym_member_id !== memberId) {
    inStore(gym.store, () => linkGymMember({ gymMemberId: memberId, accountId: account.id, gymName: gym.name }));
    attachPurchasesToAccount(gym.slug, memberId, account.id);
  }
  const sheet = await inStore(gym.store, async () => {
    const request = createRequest({ memberId, kind: 'membership', planId });
    return paySheet(request, { gymName: gym.name });
  });
  return { memberId, pay: sheet };
}

/* ── The account's gyms ──────────────────────────────────────────────── */

/** Where a gym the account is linked to (or trialling at) stands now. */
export function gymStanding(slug) {
  const tenant = findTenantBySlug(slug);
  if (!tenant || tenant.status === 'cancelled' || !existingGymStore(slug)) return { state: 'closed', name: tenant?.gym_name ?? null, tenant };
  return {
    state: tenant.status === 'suspended' ? 'lapsed' : 'open',
    name: tenant.gym_name ?? tenant.display_name,
    tenant,
  };
}
