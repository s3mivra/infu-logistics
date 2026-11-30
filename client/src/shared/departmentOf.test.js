import { it, expect } from 'vitest';
import { DEPARTMENTS, DEFAULT_DEPARTMENT, departmentOf } from './businessType.js';

it('lists every line under a department this business has', () => {
  for (const d of DEPARTMENTS) expect(departmentOf({ department: d })).toBe(d);
  for (const item of [{ department: 'Somewhere else' }, {}, null]) expect(departmentOf(item)).toBe(DEFAULT_DEPARTMENT);
});
