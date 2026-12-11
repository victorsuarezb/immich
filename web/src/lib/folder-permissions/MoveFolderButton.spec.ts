import MoveFolderButtonTest from '#lib/folder-permissions/__test__/MoveFolderButtonTest.svelte';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { render } from 'vitest-browser-svelte';

describe('MoveFolderButton', () => {
  beforeEach(() => {
    authManager.setPreferences(factory.preferences());
  });

  it('shows the button to admins on folder albums', async () => {
    authManager.setUser(factory.user({ isAdmin: true }));
    const screen = await render(MoveFolderButtonTest, { ownerId: 'unit-a' });

    await expect.element(screen.getByRole('button', { name: 'Move folder' })).toBeVisible();
  });

  it('hides the button from everyone else', async () => {
    authManager.setUser(factory.user({ isAdmin: false }));
    const screen = await render(MoveFolderButtonTest, { ownerId: 'unit-a' });

    expect(screen.container.querySelector('button')).toBeNull();
  });

  it('hides the button on albums of the admin', async () => {
    const admin = factory.user({ isAdmin: true });
    authManager.setUser(admin);
    const screen = await render(MoveFolderButtonTest, { ownerId: admin.id });

    expect(screen.container.querySelector('button')).toBeNull();
  });
});
