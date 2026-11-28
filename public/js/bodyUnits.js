/**
 * Body-weight and height display units for the member app.
 *
 * Kilograms and centimetres are what the server stores; pounds and feet are
 * this member's own display preference, kept on the device so it survives a
 * reload but never touches their logged history. Shared by the portal tabs
 * and the diet setup (views/portalNutrition.js).
 */

const UNIT_KEY = 'gymbook.portal.weightUnit';
export const LB_PER_KG = 2.20462;

export const weightUnit = {
  get() {
    try {
      return localStorage.getItem(UNIT_KEY) === 'lb' ? 'lb' : 'kg';
    } catch {
      return 'kg';
    }
  },
  set(unit) {
    try {
      localStorage.setItem(UNIT_KEY, unit === 'lb' ? 'lb' : 'kg');
    } catch {
      // A private window with storage blocked simply stays in kilograms.
    }
  },
};

/** Height is stored in centimetres; feet and inches are a display choice,
 * remembered on the device like the weight unit. Until one is picked it
 * follows the weight unit — someone weighing in pounds usually measures in feet. */
const HEIGHT_UNIT_KEY = 'gymbook.portal.heightUnit';
export const heightUnit = {
  get() {
    try {
      const saved = localStorage.getItem(HEIGHT_UNIT_KEY);
      if (saved === 'cm' || saved === 'ft') return saved;
    } catch {
      // Storage blocked: fall through to the weight unit's lead.
    }
    return weightUnit.get() === 'lb' ? 'ft' : 'cm';
  },
  set(unit) {
    try {
      localStorage.setItem(HEIGHT_UNIT_KEY, unit === 'ft' ? 'ft' : 'cm');
    } catch {
      // A private window simply forgets the choice.
    }
  },
};

/** Centimetres → whole feet and inches, carrying a rounded-up 12 inches. */
export function cmToFeetInches(cm) {
  const total = Math.round(cm / 2.54);
  return { ft: Math.floor(total / 12), inch: total % 12 };
}

export const toDisplayWeight = (kg) => (weightUnit.get() === 'lb' ? Math.round(kg * LB_PER_KG * 10) / 10 : kg);
export const toKg = (value) => (weightUnit.get() === 'lb' ? Math.round((value / LB_PER_KG) * 100) / 100 : Number(value) || 0);
export const weightLabel = (kg) => `${toDisplayWeight(kg)} ${weightUnit.get()}`;
