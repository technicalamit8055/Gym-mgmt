import { h, renderIcon } from './ui.js';

/**
 * The member app's 3D icons (public/images/icons3d, drawn by
 * scripts/gen-icons-3d.js): what a feature tile, a settings row or a stat
 * wears. Controls inside a screen — arrows, play, close, the tab bar — stay on
 * renderIcon's line icons, which take the colour of the text around them.
 */
const DRAWN = new Set([
  'activity', 'alert', 'apple', 'bag', 'barbell', 'barChart', 'bell', 'bicep', 'building', 'calendar', 'carbs', 'cash',
  'checkCircle', 'clipboard', 'clock', 'crown', 'download', 'droplet', 'dumbbell', 'fats', 'fileText', 'flame', 'gift',
  'heartPulse', 'idCard', 'info', 'invoice', 'key', 'layers', 'lockers', 'mail', 'mapPin', 'medal', 'member',
  'members', 'monitor', 'moon', 'music', 'package', 'phone', 'protein', 'qrCode', 'refreshCw', 'scale', 'seats', 'settings',
  'smartphone', 'sparkle', 'sun', 'support', 'target', 'timer', 'trendUp', 'trophy', 'utensils', 'volume',
  'wallet', 'yoga', 'zap',
]);

/** Line icons that share another one's drawing. */
const ALIAS = {
  billing: 'invoice',
  classes: 'calendar',
  equipment: 'dumbbell',
  muscleArm: 'bicep',
  nutrition: 'apple',
  person: 'member',
  revenue: 'cash',
  seat: 'seats',
  store: 'bag',
  user: 'member',
  weight: 'dumbbell',
};

/** The 3D icon for a name, or its line icon when it has not been drawn. */
export function artIcon(name, { size = 28, ...line } = {}) {
  const art = DRAWN.has(name) ? name : ALIAS[name];
  if (!art) return renderIcon(name, { size: Math.round(size * 0.8), ...line });
  return h('img', { class: 'art-icon', src: `/images/icons3d/${art}.svg`, alt: '', width: size, height: size, draggable: 'false' });
}
