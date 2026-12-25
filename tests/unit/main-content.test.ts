import { describe, expect, it } from 'vitest';
import type { MainCandidatesRaw } from '../../src/core/types.js';
import { selectMainContent } from '../../src/detection/main-content.js';

const empty: MainCandidatesRaw = { userSelector: null, mainElements: [], roleMain: [], commonIds: [] };
const c = (selector: string, focusableCount = 2) => ({ selector, focusableCount });

describe('selectMainContent', () => {
  it('prefers a user selector over landmarks', () => {
    const r = selectMainContent({ ...empty, userSelector: { selector: '#app', matches: [c('#app')] }, mainElements: [c('main')] });
    expect(r).toMatchObject({ status: 'detected', selector: '#app', strategy: 'user_selector', confidence: 'high' });
  });

  it('reports a user selector that matches nothing instead of falling back', () => {
    const r = selectMainContent({ ...empty, userSelector: { selector: '#nope', matches: [] }, mainElements: [c('main')] });
    expect(r.status).toBe('not_found');
  });

  it('uses a unique <main>', () => {
    expect(selectMainContent({ ...empty, mainElements: [c('main')] })).toMatchObject({ status: 'detected', strategy: 'main_element' });
  });

  it('refuses to guess between multiple <main> elements', () => {
    const r = selectMainContent({ ...empty, mainElements: [c('main:nth-of-type(1)'), c('main:nth-of-type(2)')], roleMain: [c('#r')] });
    expect(r).toEqual({ status: 'ambiguous', strategy: 'main_element', candidates: ['main:nth-of-type(1)', 'main:nth-of-type(2)'] });
  });

  it('falls back to role=main, then common ids with low confidence', () => {
    expect(selectMainContent({ ...empty, roleMain: [c('#r')] })).toMatchObject({ strategy: 'role_main', confidence: 'high' });
    expect(selectMainContent({ ...empty, commonIds: [c('#content'), c('#main')] })).toMatchObject({
      selector: '#content',
      strategy: 'common_id',
      confidence: 'low',
    });
  });

  it('reports not_found when nothing matches', () => {
    expect(selectMainContent(empty).status).toBe('not_found');
  });

  it('carries the focusable count through', () => {
    expect(selectMainContent({ ...empty, mainElements: [c('main', 0)] })).toMatchObject({ focusableCount: 0 });
  });
});
