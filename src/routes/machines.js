import { Router } from 'express';
import { requireMemberAuth } from '../auth.js';
import { all, get } from '../db.js';
import { notFound, tooManyRequests } from '../errors.js';
import { catalogByNames, listCatalog } from '../exerciseCatalog.js';
import { fitnessAccessFor, lastSessionSetsFor, loggedWeightsFor, previousSetsFor } from '../fitness.js';
import { ISSUE_KINDS, equipmentOr404, exercisesFor, openIssuesFor, recordScan, reportIssue } from '../floor.js';
import { withMemberData } from '../personal.js';
import { createLimiter } from '../rateLimit.js';
import { moduleEnabled } from '../verticals.js';

/**
 * What a member gets by scanning a machine's QR sticker (src/floor.js): the
 * form demo for what is done on it, their own last sets and best on each, a
 * way into the workout logger, and "this is broken".
 *
 * Any signed-in member can open a machine and report it — a broken cable is
 * worth hearing about whoever spots it. Their own history needs the tracker,
 * so a member without it gets the demo and the report button only.
 */
export const machineRoutes = Router();
machineRoutes.use(requireMemberAuth, (req, _res, next) => {
  if (!moduleEnabled('equipment')) return next(notFound('This gym does not list its equipment'));
  return next();
});

/** The photos on reports, by an unguessable token: a push notification's
 * image and an <img> cannot send a staff token. Mounted on its own, below. */
export const equipmentPhotoRoutes = Router();
equipmentPhotoRoutes.get('/:token', (req, res) => {
  const token = String(req.params.token);
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(token)) throw notFound('No such photo');
  const row = get('SELECT photo, photo_mime FROM equipment_issues WHERE photo_token = ?', [token]);
  if (!row?.photo) throw notFound('No such photo');
  res.set('Content-Type', row.photo_mime);
  res.set('Cache-Control', 'private, max-age=604800, immutable');
  res.set('Content-Disposition', 'inline');
  res.send(Buffer.from(row.photo));
});

machineRoutes.get('/:id', (req, res) => {
  const machine = equipmentOr404(req.params.id);
  if (machine.status === 'retired') throw notFound('That machine is no longer on the gym floor');
  recordScan(machine.id, req.member.id);

  const { names } = exercisesFor(machine, listCatalog());
  const catalog = catalogByNames(names);
  const fitness = moduleEnabled('fitness');
  // The tracker may be paid for at the gym or on the member's GymVym account.
  const tracker =
    fitness &&
    (fitnessAccessFor(req.member.id).has_access ||
      withMemberData(req.member.id, (id) => id !== req.member.id && fitnessAccessFor(id).has_access));

  // Sets and records live wherever the member logs: the gym, or their account.
  const history = (id) => ({
    previous: previousSetsFor(id, names),
    lastSession: lastSessionSetsFor(id, names),
    loggedWeights: loggedWeightsFor(id, names),
    prRows: names.length
      ? all(
          `SELECT exercise_name, max_weight_kg, max_reps, est_1rm_kg, achieved_at FROM exercise_prs
           WHERE member_id = ? AND exercise_name IN (${names.map(() => '?').join(', ')})`,
          [id, ...names],
        )
      : [],
  });
  const { previous, lastSession, loggedWeights, prRows } = tracker
    ? withMemberData(req.member.id, history)
    : { previous: {}, lastSession: {}, loggedWeights: {}, prRows: [] };
  const prs = new Map(prRows.map((row) => [row.exercise_name, row]));
  const gymOwn = names.length
    ? new Map(
        all(`SELECT name, muscle_group, equipment, instructions FROM exercise_library WHERE name COLLATE NOCASE IN (${names.map(() => '?').join(', ')})`, names).map((r) => [
          r.name.toLowerCase(),
          r,
        ]),
      )
    : new Map();

  const exercises = names.map((name) => {
    const entry = catalog.get(name.toLowerCase()) ?? gymOwn.get(name.toLowerCase()) ?? {};
    return {
      name,
      muscle_group: entry.muscle_group ?? 'full_body',
      equipment: entry.equipment ?? null,
      secondary_muscles: entry.secondary_muscles ?? [],
      instructions: entry.instructions ?? null,
      media_url: entry.media_url ?? null,
      media_type: entry.media_type ?? null,
      previous: previous[name] ?? null,
      last_session: lastSession[name] ?? null,
      logged_weights: loggedWeights[name] ?? null,
      pr: prs.get(name) ?? null,
    };
  });
  // What the member has actually done here comes first.
  exercises.sort((a, b) => Number(Boolean(b.previous)) - Number(Boolean(a.previous)));

  res.json({
    machine: {
      id: machine.id,
      name: machine.name,
      category: machine.category,
      quantity: machine.quantity,
      status: machine.status,
      open_issues: openIssuesFor(machine.id),
    },
    exercises,
    tracker: { available: fitness, has_access: Boolean(tracker) },
    issue_kinds: ISSUE_KINDS,
  });
});

/** Few enough that a prank can't bury the staff bell, plenty for real use. */
const reportLimiter = createLimiter({ maxAttempts: 6, windowMs: 60 * 60_000, lockoutMs: 60 * 60_000 });

machineRoutes.post('/:id/issues', (req, res) => {
  const key = `${req.tenant?.slug ?? ''}:${req.member.id}`;
  const limit = reportLimiter.check(key);
  if (limit.locked) throw tooManyRequests('You’ve sent a lot of reports — the team has them. Try again later.');
  const issue = reportIssue(req.params.id, req.body ?? {}, { memberId: req.member.id }, { prefix: req.tenantPathPrefix ?? '' });
  reportLimiter.recordAttempt(key);
  // The member sees what they sent, not who else has reported it.
  res.status(201).json({ id: issue.id, kind: issue.kind, kind_label: issue.kind_label, status: issue.status, created_at: issue.created_at });
});
