export type Samples = { readonly accepts: readonly unknown[]; readonly rejects: readonly unknown[] }

const statuses = ['draft', 'active', 'archived']
const roles = ['viewer', 'editor', 'admin']

/** Varies which optional keys are present, so that hidden classes vary too. */
export const project = (i: number) => ({
  id: `project-${i}`,
  name: `Project number ${i}`,
  status: statuses[i % 3],
  budget: i % 4 ? i * 1000.5 : null,
  createdAt: `2026-01-${10 + (i % 18)}T09:00:00Z`,
  ...(i % 2 && { dueAt: '2026-12-24' }),
  owner: { id: i, email: `owner.${i}@example.com`, ...(i % 3 && { displayName: `Owner ${i}` }) },
  tags: Array.from({ length: i % 5 }, (_, n) => `tag-${n}-${i}`),
  members: Array.from({ length: 1 + (i % 4) }, (_, n) => ({
    userId: i + n,
    role: roles[n % 3],
    active: n % 2 === 0,
  })),
  labels: { team: `team-${i % 7}`, region: 'eu', [`custom-${i % 6}`]: 'yes' },
  activity: [
    { type: 'comment', author: i, body: `Comment ${i}` },
    { type: 'assign', author: i, assignee: i + 1 },
    { type: 'close', author: i, ...(i % 2 && { reason: 'done' }) },
  ],
})

const login = { email: 'ada.lovelace@example.com', password: 'correct horse' }

export const samples = {
  string: {
    accepts: ['', 'hello'],
    rejects: [undefined, null, 1, {}, ['a']],
  },
  login: {
    accepts: [login, { ...login, remember: true }],
    rejects: [
      null,
      {},
      { ...login, email: 'nope' },
      { ...login, email: 'a@b' },
      { ...login, password: 'short' },
      { ...login, remember: 'yes' },
      { ...login, remember: undefined },
      { ...login, extra: 1 },
    ],
  },
  medium: {
    accepts: Array.from({ length: 12 }, (_, i) => project(i)),
    rejects: [
      null,
      [],
      { ...project(1), id: '' },
      { ...project(1), name: 'x'.repeat(101) },
      { ...project(1), status: 'deleted' },
      { ...project(1), budget: Infinity },
      { ...project(1), budget: undefined },
      { ...project(1), dueAt: undefined },
      { ...project(1), dueAt: 5 },
      { ...project(1), owner: { id: 1.5, email: 'a@example.com' } },
      { ...project(1), owner: { id: 1, email: 'nope' } },
      { ...project(1), owner: { id: 1, email: 'a@example.com', extra: 1 } },
      { ...project(1), tags: [1] },
      { ...project(1), members: [{ userId: 1, role: 'owner', active: true }] },
      { ...project(1), members: [{ userId: 1, role: 'admin' }] },
      { ...project(1), labels: { team: 1 } },
      { ...project(1), activity: [{ type: 'reopen', author: 1 }] },
      { ...project(1), activity: [{ type: 'comment', author: 1, body: '' }] },
      { ...project(1), activity: [{ type: 'assign', author: 1, assignee: 2, body: 'x' }] },
      { ...project(1), extra: 1 },
    ],
  },
} satisfies Record<string, Samples>
