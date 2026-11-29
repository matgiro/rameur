// Moteur de séance guidée : avance d'étape en étape selon le temps ou la distance
export const KIND_LABEL = { warmup: 'Échauffement', work: 'Effort', rest: 'Récupération', cooldown: 'Retour au calme' };

export class Workout {
  constructor(session) {
    this.session = session;
    this.steps = session.steps;
    this.index = 0;
    this.stepT0 = 0;
    this.stepD0 = 0;
    this.finished = false;
  }

  get step() { return this.steps[this.index]; }
  get next() { return this.steps[this.index + 1]; }

  /** @returns {'step'|'finished'|null} l'événement survenu */
  update(t, distance) {
    if (this.finished) return null;
    const s = this.step;
    const doneByTime = s.durationS && t - this.stepT0 >= s.durationS;
    const doneByDist = s.distanceM && distance - this.stepD0 >= s.distanceM;
    if (!doneByTime && !doneByDist) return null;
    if (this.index >= this.steps.length - 1) { this.finished = true; return 'finished'; }
    this.index++;
    this.stepT0 = t;
    this.stepD0 = distance;
    return 'step';
  }

  /** Reste de l'étape : { value, unit, ratio } */
  remaining(t, distance) {
    const s = this.step;
    if (s.distanceM) {
      const left = Math.max(0, s.distanceM - (distance - this.stepD0));
      return { value: left, unit: 'm', ratio: 1 - left / s.distanceM };
    }
    const left = Math.max(0, s.durationS - (t - this.stepT0));
    return { value: left, unit: 's', ratio: 1 - left / s.durationS };
  }
}

export function stepSize(s) {
  return s.distanceM ? `${s.distanceM} m` : s.durationS >= 60
    ? `${Math.floor(s.durationS / 60)} min${s.durationS % 60 ? ` ${s.durationS % 60} s` : ''}`
    : `${s.durationS} s`;
}

export function sessionMinutes(session) {
  // Estimation : 2:30/500 m quand l'étape est en distance
  const sec = session.steps.reduce((a, s) => a + (s.durationS || (s.distanceM / 500) * 150), 0);
  return Math.round(sec / 60);
}
