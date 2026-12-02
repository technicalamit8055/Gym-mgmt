import { t } from '../../vertical.js';
import { renderCoachingDashboard } from './dashboard.js';
import { renderAttendanceDesk } from './attendance.js';
import { renderAcademics, renderBatchDetail } from './academics.js';
import { renderTimetable } from './timetable.js';
import { renderTests, renderTestDetail } from './tests.js';
import { renderOmrScanner } from './omr.js';
import { renderMaterials } from './materials.js';
import { renderRecordings } from './recordings.js';
import { renderFees } from './fees.js';
import { renderAdmissions } from './admissions.js';
import { renderFaculty } from './faculty.js';
import { renderCoachingStore } from './store.js';
import { renderSmartboards } from './smartboards.js';
import { renderInstituteLandingManagement } from './landingPage.js';

/**
 * CoachBook's sidebar, phone tabs and routes — the third vertical's share of
 * app.js's buildNav()/buildRoutes()/buildTabs(), kept with its own views.
 * Built per call (never at module load) for the reason app.js gives: t()
 * only answers for this vertical once boot() has called setVertical().
 */

export function coachingNav() {
  return [
    { section: 'Daily' },
    { path: '/dashboard', label: 'Dashboard', icon: 'dashboard' },
    { path: '/attendance', label: 'Attendance desk', icon: 'checkin' },
    { path: '/check-in', label: 'Gate check-in', icon: 'scan' },
    { path: '/members', label: t('members'), icon: 'members' },
    { section: 'Academic' },
    { path: '/courses', label: 'Courses & batches', icon: 'graduation' },
    { path: '/timetable', label: 'Timetable', icon: 'calendar' },
    { path: '/tests', label: 'Tests & marks', icon: 'trophy' },
    { path: '/materials', label: 'Study material', icon: 'fileText' },
    { path: '/recordings', label: 'Recorded lectures', icon: 'play' },
    { section: 'Business' },
    // Money, so the API limits the whole fees screen to the billing roles —
    // hidden rather than letting a teacher click into a 403.
    { path: '/fees', label: 'Fees & installments', icon: 'wallet', roles: ['admin', 'manager'] },
    // The CoachBook store's pickups and the institute's cut — money too.
    { path: '/store', label: 'Study store', icon: 'bag', roles: ['admin', 'manager'] },
    { path: '/admissions', label: 'Admissions', icon: 'userPlus' },
    { path: '/reports', label: 'Reports', icon: 'reports', perm: 'finance' },
    { path: '/whatsapp', label: 'WhatsApp', icon: 'whatsapp', roles: ['admin', 'manager'] },
    { path: '/notifications', label: 'Push notifications', icon: 'bell', roles: ['admin', 'manager'] },
    { section: 'Operations' },
    { path: '/faculty', label: 'Faculty', icon: 'users' },
    { path: '/website', label: 'Website', icon: 'globe', roles: ['admin', 'manager'] },
    { path: '/devices', label: 'Biometric devices', icon: 'devices' },
    // A paired board can start any lecture in its room, so the API keeps
    // pairing to managers — hidden from everyone else.
    { path: '/smartboards', label: 'Smartboards', icon: 'monitor', roles: ['admin', 'manager'] },
    { path: '/staff', label: 'Staff accounts', icon: 'staff' },
    { path: '/templates', label: 'Print templates', icon: 'print', roles: ['admin', 'manager'] },
    { path: '/settings', label: t('settings'), icon: 'settings' },
    { path: '/whats-new', label: "What's new", icon: 'sparkle' },
  ];
}

/** The four everyday screens on the phone tab bar. */
export function coachingTabs() {
  return [
    { path: '/dashboard', label: 'Home', icon: 'home' },
    { path: '/attendance', label: 'Attendance', icon: 'checkin' },
    { path: '/members', label: t('members'), icon: 'members' },
    { path: '/tests', label: 'Tests', icon: 'trophy' },
  ];
}

export function coachingRoutes() {
  return [
    { pattern: /^\/dashboard$/, title: 'Dashboard', view: renderCoachingDashboard },
    {
      pattern: /^\/attendance$/,
      title: 'Attendance desk',
      icon: 'checkin',
      iconTone: 'blue',
      subtitle: 'One tap per student — absent students’ parents are alerted on WhatsApp',
      view: renderAttendanceDesk,
    },
    {
      pattern: /^\/courses$/,
      title: 'Courses & batches',
      icon: 'graduation',
      iconTone: 'violet',
      subtitle: 'Programs, subjects, batches, fee structures and classrooms',
      view: renderAcademics,
    },
    { pattern: /^\/batches\/(\d+)$/, title: 'Batch', view: renderBatchDetail },
    {
      pattern: /^\/timetable$/,
      title: 'Timetable',
      icon: 'calendar',
      iconTone: 'orange',
      subtitle: 'Weekly lectures by batch, teacher and room — clashes are caught as you plan',
      view: renderTimetable,
    },
    {
      pattern: /^\/tests$/,
      title: 'Tests & marks',
      icon: 'trophy',
      iconTone: 'amber',
      subtitle: 'Weekly tests, mocks and DPPs — marks, ranks and parent scorecards',
      view: renderTests,
    },
    { pattern: /^\/tests\/(\d+)$/, title: 'Test', view: renderTestDetail },
    { pattern: /^\/tests\/(\d+)\/scan$/, title: 'Scan OMR sheets', view: renderOmrScanner },
    {
      pattern: /^\/materials$/,
      title: 'Study material',
      icon: 'fileText',
      iconTone: 'blue',
      subtitle: 'Notes, DPPs, PYQs and assignments for each batch',
      view: renderMaterials,
    },
    {
      pattern: /^\/recordings$/,
      title: 'Recorded lectures',
      icon: 'play',
      iconTone: 'violet',
      subtitle: 'Every class students can rewatch in My Batches, by batch, subject and chapter',
      view: renderRecordings,
    },
    {
      // `/fees/confirm` opens straight on the "To confirm" queue (a staff alert's link).
      pattern: /^\/fees(?:\/(confirm))?$/,
      title: 'Fees & installments',
      icon: 'wallet',
      iconTone: 'green',
      subtitle: 'Course fees, installment schedules, collections and receipts',
      view: renderFees,
    },
    {
      pattern: /^\/store$/,
      title: 'Study store',
      icon: 'bag',
      iconTone: 'orange',
      subtitle: 'Books and stationery your students buy in the app — pickups at the office and your earnings',
      view: renderCoachingStore,
    },
    {
      pattern: /^\/admissions$/,
      title: 'Admissions',
      icon: 'userPlus',
      iconTone: 'violet',
      subtitle: 'Inquiries, demo classes and follow-ups, through to admission',
      view: renderAdmissions,
    },
    {
      pattern: /^\/faculty$/,
      title: 'Faculty',
      icon: 'users',
      iconTone: 'blue',
      subtitle: 'Teachers, what they teach, weekly load and this month’s lectures',
      view: renderFaculty,
    },
    {
      pattern: /^\/smartboards$/,
      title: 'Smartboards',
      icon: 'monitor',
      iconTone: 'violet',
      subtitle: 'Classroom boards running CoachBook Studio — add one and pair it with a code',
      view: renderSmartboards,
    },
    {
      pattern: /^\/website$/,
      title: 'Institute Website',
      icon: 'globe',
      iconTone: 'blue',
      subtitle: 'The public page your custom domain opens on — courses, results and an enquiry form',
      view: renderInstituteLandingManagement,
    },
  ];
}
