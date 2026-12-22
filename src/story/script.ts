export type CheckId = 'read' | 'clock' | 'mirror' | 'switch' | 'sit'

/** The dreamer's list. `task` is what the notebook says, `done` is what it says once you've tried it. */
export const CHECKS: { id: CheckId; task: string; done: string }[] = [
  { id: 'read', task: 'Read something twice.', done: 'The words changed.' },
  { id: 'clock', task: 'Look away from a clock, then back.', done: 'The time jumped.' },
  { id: 'mirror', task: 'Find yourself in a mirror.', done: 'Nobody there.' },
  { id: 'switch', task: 'Flip a light switch.', done: 'It worked on the sun.' },
  { id: 'sit', task: 'Sit down. Decide.', done: 'Awake.' },
]

export const SIGN_FACES = [
  ['LAKE', '0.4 KM'],
  ['LATE', 'O.4 KM'],
  ['AWAKE', '0.4 KM'],
  ['LAKE', '4.0 KM'],
  ['LEAK', '0.4 KM'],
  ['LAKE', 'YOU ARE', 'ALREADY THERE'],
]

export const LINES = {
  start: 'You had a list for this. Five ways to tell.',
  signFirst: 'Four hundred metres to the lake. Easy enough.',
  signAgain: 'That is not what it said.',
  clockFirst: 'Somebody nailed a clock to a pine.',
  clockAgain: 'You only looked away for a second.',
  mirrorFirst: 'The trees are in it. The path is in it.',
  mirrorAgain: 'You are not.',
  switchFirst: 'A light switch, wired to nothing.',
  switchOff: 'Oh.',
  switchOn: 'There it is again.',
  shadow: 'You have not cast a shadow all morning.',
  sun: 'The sun has been coming up since you set out. It is not getting anywhere.',
  lake: 'Every detail is right. That was always the strange part.',
  chair: 'One chair. It has been waiting.',
} as const

/** Lines spoken when the walker reaches a point along the trail (0..1), once each. */
export const TRAIL_LINES: { at: number; line: keyof typeof LINES }[] = [
  { at: 0.05, line: 'start' },
  { at: 0.4, line: 'sun' },
  { at: 0.79, line: 'shadow' },
  { at: 0.94, line: 'lake' },
]
