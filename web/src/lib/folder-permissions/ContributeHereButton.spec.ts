import ContributeHereButtonTest from '#lib/folder-permissions/__test__/ContributeHereButtonTest.svelte';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { render } from 'vitest-browser-svelte';

describe('ContributeHereButton', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ editableOwnerIds: ['unit-a'] }))),
    );
    authManager.setUser(factory.user({ isAdmin: false }));
    authManager.setPreferences(factory.preferences());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the button on albums of folders the user can edit', async () => {
    const screen = await render(ContributeHereButtonTest, { ownerId: 'unit-a' });

    await expect.element(screen.getByRole('button', { name: 'Add photos to this album' })).toBeVisible();
  });

  it('hides the button on other albums', async () => {
    const screen = await render(ContributeHereButtonTest, { ownerId: 'unit-b' });

    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.container.querySelector('button')).toBeNull();
  });
});
