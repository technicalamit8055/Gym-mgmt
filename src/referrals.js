import crypto from 'node:crypto';
import { all, get, run, tx } from './db.js';
import { badRequest, notFound } from './errors.js';
import { notifyMember } from './notifications.js';
import {
  appendNote,
  cleanText,
  deskSettings,
  issueTrialPass,
  openLeadForPhone,
  passState,
  passView,
  trialEligibility,
} from './trialPasses.js';
import { addDays, today } from './validate.js';
import { moduleEnabled } from './verticals.js';
import { phoneKey } from './waChat.js';

/**
 * GymVym's member referrals: an active member shares their invite link, a
 * friend claims a free trial pass through it, and when that friend joins and
 * pays, the member earns the reward the gym chose.
 *
 * The pass is an ordinary trial pass (src/trialPasses.js), issued without the
 * desk's override, so a friend gets one under exactly the rules a WhatsApp
 * enquiry would: one per number every trial_cooldown_days, not for someone
 * already on the roster, within the booking window and the daily cap. It
 * checks in at the desk like any other pass.
 *
 * A referral is rewarded once, the first time settleReferralFor() finds the
 * friend holding a membership with a payment against it. That is called from
 * everywhere membership money is recorded (sellMembership, the desk's
 * payments, a confirmed online payment), so the order the desk does things in
 * — convert the lead, sell the plan, take the money — does not matter.
 *
 * Rewards: 'days' extends the member's current membership (or, with none
 * running, waits — 'held' — and is added to their next one); 'credit' is an
 * amount the desk takes off a purchase and marks used; 'none' still tracks
 * the referral so the member sees their friend joined.
 *
 * Invite passes are stored with issued_by 'staff': the column's CHECK allows
 * only 'ai' and 'staff', and widening it means rebuilding trial_passes, whose
 * trial_visits cascade. The referral row is what records where it came from.
 */

export const REWARD_TYPES = ['none', 'days', 'credit'];

/** A friend's referral still counts toward the member if they join within
 * this many days of claiming — when the desk files them as a member by hand
 * rather than converting the lead, their phone number is the only link. */
const PHONE_MATCH_DAYS = 90;

/* ── Invite codes ────────────────────────────────────────────────────── */

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_RE = /^[A-Z2-9]{6}$/;

function newInviteCode() {
  for (;;) {
    let code = '';
    for (let i = 0; i < 6; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    if (!get('SELECT 1 FROM members WHERE referral_code = ?', [code])) return code;
  }
}

/** The code as typed or pasted, or null when it cannot be one. */
export function cleanInviteCode(raw) {
  const code = String(raw ?? '').replace(/[\s-]+/g, '').toUpperCase();
  return CODE_RE.test(code) ? code : null;
}

/** The member's invite code, made on first use. */
export function inviteCodeFor(memberId) {
  const row = get('SELECT referral_code FROM members WHERE id = ?', [memberId]);
  if (!row) throw notFound('Member not found');
  if (row.referral_code) return row.referral_code;
  const code = newInviteCode();
  run('UPDATE members SET referral_code = ? WHERE id = ? AND referral_code IS NULL', [code, memberId]);
  return get('SELECT referral_code FROM members WHERE id = ?', [memberId]).referral_code;
}

/** The invite link a member shares: the gym's own address and a public page. */
export const inviteLink = (baseUrl, code) => `${String(baseUrl).replace(/\/$/, '')}/#/invite?ref=${code}`;

/* ── Who may invite ──────────────────────────────────────────────────── */

/** The gym's referral settings, or null on an account without trials. */
export function referralSettings() {
  if (!moduleEnabled('trials')) return null;
  const s = deskSettings();
  return {
    enabled: Boolean(s.referral_enabled),
    reward_type: REWARD_TYPES.includes(s.referral_reward_type) ? s.referral_reward_type : 'none',
    reward_days: s.referral_reward_days,
    reward_credit: s.referral_reward_credit,
    trial_days: s.trial_days,
    trial_visits: Math.min(s.trial_visits, s.trial_days),
  };
}

/** The reward in words, for the app and the invite page: "7 bonus days". */
export function rewardLabel({ reward_type: type, reward_days: days, reward_credit: credit }, { currency = '₹' } = {}) {
  if (type === 'days') return `${days} bonus day${days === 1 ? '' : 's'} on your membership`;
  if (type === 'credit') return `${currency}${Number(credit).toLocaleString('en-IN')} store credit`;
  return null;
}

/** The member's running membership, if any — the reward days' target. */
const runningMembership = (memberId) =>
  get(
    "SELECT * FROM subscriptions WHERE member_id = ? AND status = 'active' AND session_id IS NULL AND end_date >= ? ORDER BY end_date DESC LIMIT 1",
    [memberId, today()],
  );

/**
 * Why this member may not invite right now, or null when they may. Only an
 * active member with a running membership invites: the link is the gym
 * vouching for the friend through someone who trains there.
 */
export function inviteBlock(member) {
  const s = referralSettings();
  if (!s) return 'Invites are not available at this gym.';
  if (!s.enabled) return 'Invites are switched off at this gym right now.';
  if (!member || member.status !== 'active' || member.account_deleted_at) return 'Invites are for active members.';
  if (!runningMembership(member.id)) return 'Invites open up while you have an active membership.';
  return null;
}

/* ── Claiming an invite ──────────────────────────────────────────────── */

/** The member behind an invite code, if it is one. */
export function referrerForCode(raw) {
  const code = cleanInviteCode(raw);
  return code ? get('SELECT * FROM members WHERE referral_code = ?', [code]) : undefined;
}

/** What a friend opening the link is shown: the inviter's first name only. */
export function invitePreview(raw) {
  const member = referrerForCode(raw);
  if (!member) throw notFound('This invite link is not valid');
  const s = referralSettings();
  const block = inviteBlock(member);
  return {
    referrer_first_name: member.first_name,
    open: !block,
    closed_reason: block ? 'This invite is no longer open. Ask your friend for a new link, or contact the gym.' : null,
    trial_days: s?.trial_days ?? null,
    trial_visits: s?.trial_visits ?? null,
  };
}

/** Refusals from trialEligibility(), reworded for a stranger: never whose
 * number it is or when they last visited. */
const PUBLIC_REFUSAL = {
  member: 'This number is already registered with the gym — sign in to the app instead.',
  cooldown: 'This number has already had a free trial recently. Contact the gym to visit again.',
  full: 'All trial spots for that day are taken. Try another day.',
  too_far: null, // the reason names the last bookable date, which is fine to show
  past: null,
  bad_date: null,
  no_phone: null,
};

/**
 * A friend claiming a member's invite with their name and number. Resolves
 * to { ok: true, pass, lead, referral } with a new pass, or { ok: false,
 * code, reason } with a reason to show the friend.
 *
 * A number that already holds a usable pass gets `already_issued` without
 * the pass itself: anyone can type a number, and the pass code is what lets
 * someone in. The desk or WhatsApp has the pass for them.
 */
export function claimInvite(raw, { name, phone, startOn = today() }) {
  const referrer = referrerForCode(raw);
  if (!referrer) throw notFound('This invite link is not valid');
  const block = inviteBlock(referrer);
  if (block) return { ok: false, code: 'closed', reason: 'This invite is no longer open. Ask your friend for a new link, or contact the gym.' };

  const friendName = cleanText(name, 100);
  if (!friendName || friendName.length < 2) return { ok: false, code: 'no_name', reason: 'Enter your name.' };
  const key = phoneKey(phone);
  if (!key || key.length < 10) return { ok: false, code: 'no_phone', reason: 'Enter a 10-digit mobile number.' };
  if (referrer.phone && phoneKey(referrer.phone) === key) {
    return { ok: false, code: 'self', reason: 'This is your friend’s own number — enter yours.' };
  }

  return tx(() => {
    let lead = openLeadForPhone(key);
    if (lead) {
      const pass = get("SELECT * FROM trial_passes WHERE lead_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1", [lead.id]);
      if (pass && ['upcoming', 'active'].includes(passState(pass))) {
        return { ok: false, code: 'already_issued', reason: 'This number already has a free trial pass. Show it at the desk, or ask the gym to send it again.' };
      }
    }

    // Checked before a lead is filed, so a refused claim leaves nothing behind.
    const eligibility = trialEligibility(key, { startOn });
    if (!eligibility.ok) return { ok: false, code: eligibility.code, reason: PUBLIC_REFUSAL[eligibility.code] ?? eligibility.reason };

    const referrerName = `${referrer.first_name} ${referrer.last_name || ''}`.trim();
    const line = `Claimed ${referrerName}'s (${referrer.code}) invite from the member app.`;
    if (lead) {
      run(`UPDATE gym_leads SET name = COALESCE(name, ?), notes = ?, updated_at = datetime('now') WHERE id = ?`, [
        friendName,
        appendNote(lead.notes, line, { by: 'Invite' }),
        lead.id,
      ]);
    } else {
      const info = run("INSERT INTO gym_leads (name, phone, source, notes) VALUES (?, ?, 'referral', ?)", [
        friendName,
        String(phone).trim().slice(0, 30),
        appendNote(null, line, { by: 'Invite' }),
      ]);
      lead = { id: Number(info.lastInsertRowid) };
    }
    lead = get('SELECT * FROM gym_leads WHERE id = ?', [lead.id]);

    const result = issueTrialPass(lead, { startOn, issuedBy: 'referral' });
    if (!result.ok) {
      throw badRequest(PUBLIC_REFUSAL[result.code] ?? result.reason, { code: result.code });
    }
    const info = run('INSERT INTO member_referrals (referrer_id, lead_id, pass_id, friend_name, phone_key) VALUES (?, ?, ?, ?, ?)', [
      referrer.id,
      lead.id,
      result.pass.id,
      lead.name || friendName,
      key,
    ]);
    return { ok: true, pass: result.pass, lead: get('SELECT * FROM gym_leads WHERE id = ?', [lead.id]), referral_id: Number(info.lastInsertRowid), referrer };
  });
}

/* ── Rewarding ───────────────────────────────────────────────────────── */

/** Whether a member has paid toward a membership — "joined", for a referral. */
const hasPaidMembership = (memberId) =>
  Boolean(
    get(
      `SELECT 1 FROM payments p JOIN subscriptions s ON s.id = p.subscription_id
       WHERE p.member_id = ? AND p.amount > 0 LIMIT 1`,
      [memberId],
    ),
  );

/** The open referral that brought this member in, if any: through the lead
 * the desk converted, or — filed as a member by hand — their number, within
 * PHONE_MATCH_DAYS of claiming and on a lead nobody else converted. */
function openReferralFor(member) {
  const viaLead = get(
    `SELECT r.* FROM member_referrals r JOIN gym_leads l ON l.id = r.lead_id
     WHERE l.member_id = ? AND r.status = 'claimed' ORDER BY r.id LIMIT 1`,
    [member.id],
  );
  if (viaLead) return viaLead;
  const key = phoneKey(member.phone);
  if (!key || key.length < 10) return null;
  return (
    get(
      `SELECT r.* FROM member_referrals r LEFT JOIN gym_leads l ON l.id = r.lead_id
       WHERE r.phone_key = ? AND r.status = 'claimed' AND r.referrer_id != ?
         AND r.created_at >= datetime('now', ?)
         AND (l.id IS NULL OR l.member_id IS NULL OR l.member_id = ?)
       ORDER BY r.id LIMIT 1`,
      [key, member.id, `-${PHONE_MATCH_DAYS} days`, member.id],
    ) ?? null
  );
}

/** Adds reward days to a membership and notes why on it. */
function extendMembership(sub, days, why) {
  run(`UPDATE subscriptions SET end_date = ?, note = ? WHERE id = ?`, [
    addDays(sub.end_date, days),
    [sub.note, why].filter(Boolean).join(' · ').slice(0, 500),
    sub.id,
  ]);
}

/**
 * Rewards the member who referred `memberId`, if this member came in on an
 * invite, has now paid toward a membership, and the referral is not already
 * rewarded. Safe to call after every payment: it does nothing most of the
 * time, and a referral is only ever rewarded once (the status flip is the
 * guard). Must run inside the tenant's context; joins the caller's
 * transaction when there is one. Returns the rewarded referral or null.
 */
export function settleReferralFor(memberId) {
  if (!moduleEnabled('trials')) return null;
  const member = get('SELECT * FROM members WHERE id = ?', [memberId]);
  if (!member) return null;
  const referral = openReferralFor(member);
  if (!referral || referral.referrer_id === member.id) return null;
  if (!hasPaidMembership(member.id)) return null;

  const s = referralSettings();
  const type = s.reward_type;
  const outcome = tx(() => {
    const flipped = run(
      `UPDATE member_referrals SET status = 'rewarded', friend_member_id = ?, reward_type = ?, reward_days = ?, reward_credit = ?,
              rewarded_at = datetime('now')
       WHERE id = ? AND status = 'claimed'`,
      [member.id, type, type === 'days' ? s.reward_days : null, type === 'credit' ? s.reward_credit : null, referral.id],
    );
    if (!flipped.changes) return null;

    // A lead the desk never converted is converted now: the friend joined.
    const lead = referral.lead_id ? get('SELECT * FROM gym_leads WHERE id = ?', [referral.lead_id]) : null;
    if (lead && lead.status !== 'converted') {
      run(
        `UPDATE gym_leads SET status = 'converted', member_id = ?, converted_on = ?, follow_up_on = NULL, notes = ?, updated_at = datetime('now') WHERE id = ?`,
        [member.id, today(), appendNote(lead.notes, `Joined as a member (${member.code}).`, { by: 'Desk' }), lead.id],
      );
    }

    let rewardStatus = type === 'credit' ? 'credit' : 'none';
    let subscriptionId = null;
    if (type === 'days') {
      const sub = runningMembership(referral.referrer_id);
      if (sub) {
        extendMembership(sub, s.reward_days, `+${s.reward_days} days: referred ${member.first_name} (${member.code})`);
        rewardStatus = 'applied';
        subscriptionId = sub.id;
      } else {
        rewardStatus = 'held';
      }
    }
    run('UPDATE member_referrals SET reward_status = ?, reward_subscription_id = ? WHERE id = ?', [rewardStatus, subscriptionId, referral.id]);
    return get('SELECT * FROM member_referrals WHERE id = ?', [referral.id]);
  });
  if (outcome) queueRewardNotice(outcome, member);
  return outcome;
}

/**
 * Adds any reward days a member earned while no membership was running to
 * the one just sold. Called by sellMembership() inside its transaction.
 */
export function applyHeldRewards(memberId, subscriptionId) {
  if (!moduleEnabled('trials')) return 0;
  const held = all("SELECT * FROM member_referrals WHERE referrer_id = ? AND reward_status = 'held' ORDER BY id", [memberId]);
  let added = 0;
  for (const referral of held) {
    const sub = get('SELECT * FROM subscriptions WHERE id = ?', [subscriptionId]);
    if (!sub || sub.session_id != null) return added;
    extendMembership(sub, referral.reward_days, `+${referral.reward_days} days: referral reward`);
    run("UPDATE member_referrals SET reward_status = 'applied', reward_subscription_id = ? WHERE id = ?", [subscriptionId, referral.id]);
    added += referral.reward_days;
  }
  return added;
}

/** Tells the member their friend joined. After the caller's transaction
 * commits — a push is not something to send for a sale that rolls back. */
function queueRewardNotice(referral, friend) {
  const reward = rewardLabel(referral);
  const body =
    referral.reward_status === 'held'
      ? `${friend.first_name} joined on your invite. Your ${reward} will be added when you renew.`
      : reward
        ? `${friend.first_name} joined on your invite — you earned ${reward}.`
        : `${friend.first_name} joined on your invite. Thanks for bringing a friend!`;
  setImmediate(() => {
    try {
      const still = get('SELECT 1 FROM member_referrals WHERE id = ? AND status = ?', [referral.id, 'rewarded']);
      if (!still) return;
      notifyMember(referral.referrer_id, {
        category: 'membership',
        title: 'Your friend joined',
        body,
        screen: 'profile',
        dedupeKey: `referral-${referral.id}`,
      }).catch((err) => console.error('[referrals] notice failed:', err.message));
    } catch (err) {
      console.error('[referrals] notice failed:', err.message);
    }
  });
}

/** The desk marking a credit reward used at the counter. */
export function redeemCredit(referralId, userId = null) {
  const referral = get('SELECT * FROM member_referrals WHERE id = ?', [referralId]);
  if (!referral) throw notFound('Referral not found');
  if (referral.reward_status !== 'credit') {
    throw badRequest(referral.reward_status === 'redeemed' ? 'This credit was already used' : 'This referral has no credit to use');
  }
  run("UPDATE member_referrals SET reward_status = 'redeemed', redeemed_at = datetime('now'), redeemed_by = ? WHERE id = ?", [userId, referralId]);
  return get('SELECT * FROM member_referrals WHERE id = ?', [referralId]);
}

/* ── What the member and the desk see ────────────────────────────────── */

/** "Priya S." — a friend's name in the referrer's app. */
const shortName = (name) => {
  const [first, ...rest] = String(name || '').trim().split(/\s+/);
  const last = rest.at(-1);
  return last ? `${first} ${last[0].toUpperCase()}.` : first || 'Your friend';
};

/**
 * Where a referral stands, for the member: 'invited' (pass not used yet),
 * 'visited' (came in on it), 'ended' (pass lapsed or cancelled before they
 * joined), 'joined' (a member, not yet paid) or 'rewarded'.
 */
function referralStage(row) {
  if (row.status === 'rewarded') return 'rewarded';
  if (row.lead_status === 'converted') return 'joined';
  const pass = row.pass_id ? get('SELECT * FROM trial_passes WHERE id = ?', [row.pass_id]) : null;
  if (!pass) return 'ended';
  const view = passView(pass);
  if (view.visits_used > 0) return 'visited';
  return ['upcoming', 'active'].includes(view.state) ? 'invited' : 'ended';
}

const REFERRAL_ROWS = `
  SELECT r.*, l.status AS lead_status
  FROM member_referrals r LEFT JOIN gym_leads l ON l.id = r.lead_id
`;

/** A member's referrals, newest first, and what they have earned. */
export function memberReferrals(memberId) {
  const rows = all(`${REFERRAL_ROWS} WHERE r.referrer_id = ? ORDER BY r.id DESC LIMIT 100`, [memberId]);
  const items = rows.map((row) => ({
    id: row.id,
    friend: shortName(row.friend_name),
    stage: referralStage(row),
    claimed_on: row.created_at,
    rewarded_at: row.rewarded_at,
    reward: row.status === 'rewarded' ? rewardLabel(row) : null,
    reward_status: row.reward_status,
  }));
  const rewarded = rows.filter((r) => r.status === 'rewarded');
  return {
    items,
    totals: {
      invited: rows.length,
      joined: rewarded.length,
      days_earned: rewarded.filter((r) => r.reward_type === 'days').reduce((n, r) => n + (r.reward_days || 0), 0),
      days_waiting: rewarded.filter((r) => r.reward_status === 'held').reduce((n, r) => n + (r.reward_days || 0), 0),
      credit_available: rewarded.filter((r) => r.reward_status === 'credit').reduce((n, r) => n + (r.reward_credit || 0), 0),
    },
  };
}

/** The member who invited a lead, for the desk's lead card and check-in. */
export function referrerOfLead(leadId) {
  const row = get(
    `SELECT m.id, m.code, m.first_name, m.last_name FROM member_referrals r JOIN members m ON m.id = r.referrer_id
     WHERE r.lead_id = ? ORDER BY r.id DESC LIMIT 1`,
    [leadId],
  );
  return row ? { member_id: row.id, code: row.code, name: `${row.first_name} ${row.last_name || ''}`.trim() } : null;
}

/** Every referral, for the desk: who brought whom and what is owed. */
export function deskReferrals({ rewardStatus = null } = {}) {
  const where = rewardStatus ? 'WHERE r.reward_status = ?' : '';
  return all(
    `SELECT r.*, l.status AS lead_status, m.code AS referrer_code, m.first_name || ' ' || COALESCE(m.last_name, '') AS referrer_name,
            f.code AS friend_code
     FROM member_referrals r
     JOIN members m ON m.id = r.referrer_id
     LEFT JOIN gym_leads l ON l.id = r.lead_id
     LEFT JOIN members f ON f.id = r.friend_member_id
     ${where}
     ORDER BY CASE r.reward_status WHEN 'credit' THEN 0 WHEN 'held' THEN 1 ELSE 2 END, r.id DESC
     LIMIT 300`,
    rewardStatus ? [rewardStatus] : [],
  ).map((row) => ({
    id: row.id,
    referrer_id: row.referrer_id,
    referrer_name: row.referrer_name.trim(),
    referrer_code: row.referrer_code,
    friend_name: row.friend_name,
    friend_member_id: row.friend_member_id,
    friend_code: row.friend_code,
    lead_id: row.lead_id,
    stage: referralStage(row),
    reward_type: row.reward_type,
    reward_days: row.reward_days,
    reward_credit: row.reward_credit,
    reward_status: row.reward_status,
    claimed_on: row.created_at,
    rewarded_at: row.rewarded_at,
    redeemed_at: row.redeemed_at,
  }));
}

/** The message a member shares, with the link at the end. */
export function inviteMessage({ gymName, firstName, link, trialDays }) {
  const days = trialDays === 1 ? 'a free day' : `${trialDays} free days`;
  return `Hey! I train at ${gymName} — come try it with ${days} on me. Grab your free trial pass here: ${link}${firstName ? `\n— ${firstName}` : ''}`;
}

