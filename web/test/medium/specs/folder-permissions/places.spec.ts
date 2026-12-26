import { Route } from '#lib/route.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';

const home = {
  id: 'home',
  name: 'Casa de José y Mª Ángeles',
  latitude: 39.4371,
  longitude: -0.4655,
  canManage: true,
  folders: ['familia'],
};
const trevi = {
  name: 'Fontana di Trevi',
  detail: 'Piazza di Trevi, Trevi, Roma, Lazio, 00187, Italia',
  latitude: 41.9009,
  longitude: 12.4833,
};

test('a precise place is found, chosen and saved for later', async ({ page, data, api, app }) => {
  const asset = factory.asset({ ownerId: data.user.id });
  data.addAssets([asset]);
  const places = [home];
  await page.route('**/api/folder-permissions/me', (route) => route.fulfill({ json: { editableOwnerIds: [] } }));
  await page.route('**/api/folder-permissions/places', async (route, request) => {
    if (request.method() === 'POST') {
      places.push({ ...home, ...(request.postDataJSON() as object), id: 'new' });
    }
    await route.fulfill({
      json: {
        places,
        canShare: true,
        audience: {
          groups: [
            { name: 'Familia', parent: null },
            { name: 'Suárez', parent: 'Familia' },
          ],
          people: [{ id: 'tia', name: 'Tía Carmen' }],
        },
        folders: [
          { ownerId: 'familia', path: 'Familia' },
          { ownerId: 'viajes', path: 'Viajes' },
        ],
      },
    });
  });
  await page.route('**/api/folder-permissions/places/search?*', (route) =>
    route.fulfill({ json: { places: [trevi], failed: false } }),
  );
  await page.goto(Route.viewAsset(asset));
  await app.viewer.openDetailPanel();
  await page.getByTitle(/^(add|edit)_location$/).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: home.name, exact: true })).toBeVisible();
  await dialog.getByRole('textbox', { name: 'search_places' }).fill('fontana di trevi');
  await dialog.getByRole('textbox', { name: 'search_places' }).press('Enter');
  await dialog.getByRole('button', { name: 'Piazza di Trevi' }).click();
  await dialog.getByRole('button', { name: 'Save this place' }).click();
  await dialog.getByRole('radio', { name: 'Only the groups and people' }).check();
  await dialog.getByRole('checkbox', { name: 'Familia' }).check();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Fontana di Trevi', exact: true })).toBeVisible();

  await dialog.getByRole('button', { name: 'confirm' }).click();
  await expect(dialog).toHaveCount(0);
  expect(api.updateAsset).toHaveBeenCalledWith(
    expect.objectContaining({ body: { latitude: trevi.latitude, longitude: trevi.longitude } }),
  );
});
