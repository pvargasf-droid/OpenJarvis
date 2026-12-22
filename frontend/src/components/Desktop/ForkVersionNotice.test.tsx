import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ForkVersionNotice } from './ForkVersionNotice';

describe('fork desktop version notice', () => {
  it('shows the running fork version and manual-only update policy', () => {
    const markup = renderToStaticMarkup(<ForkVersionNotice />);
    expect(markup).toContain('1.0.5-litert.1');
    expect(markup).toContain('Manual updates only');
    expect(markup).toContain('does not check for or install official desktop updates');
    expect(markup).not.toContain('Check now');
    expect(markup).not.toContain('Download update');
  });
});
