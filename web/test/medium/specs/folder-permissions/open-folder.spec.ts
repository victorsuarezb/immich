import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';

test('the name of a folder opens its photos in another tab and keeps unsaved permissions', async ({
  page,
  context,
  data,
}) => {
  data.user.isAdmin = true;
  const owner = factory.user({ name: 'Familia' });
  const photos = ['2020 02 08 Cumpleaños/a.jpg', '2020 03 04 Fallas/Valencia/b.jpg', 'Playa/c.jpg'].map((file) =>
    factory.asset({
      ownerId: owner.id,
      originalPath: `/nas/Familia/${file}`,
      originalFileName: file.split('/').at(-1)!,
    }),
  );
  data.addAssets(photos);
  const table = {
    root: '/nas',
    groups: { Primos: ['padre@x.com'] },
    units: [{ path: 'Familia', groups: { Primos: 'view' }, people: {} }],
  };
  const folders = [
    'Familia',
    'Familia/2020 02 08 Cumpleaños',
    'Familia/2020 03 04 Fallas',
    'Familia/2020 03 04 Fallas/Valencia',
    'Familia/Playa',
    'Familia/Vacía',
  ];
  // the page keeps the routes of earlier tests, which win over those of the context
  for (const target of [context, page]) {
    await target.route('**/api/admin/folder-permissions/panel', (route) =>
      route.fulfill({
        json: { table, users: [{ id: 'p', email: 'padre@x.com', name: 'Padre', isAdmin: false }], folders },
      }),
    );
    await target.route('**/api/admin/folder-permissions/people', (route) => route.fulfill({ json: [] }));
    await target.route('**/api/admin/folder-permissions/table/status', (route) =>
      route.fulfill({ json: { running: false } }),
    );
    await target.route('**/api/folder-permissions/view/paths', (route) =>
      route.fulfill({ json: data.uniqueOriginalPaths().map((path) => path.replace('/nas/', '')) }),
    );
    await target.route('**/api/folder-permissions/view/assets?*', (route, request) =>
      route.fulfill({ json: data.assetsByOriginalPath(`nas/${new URL(request.url()).searchParams.get('path')}`) }),
    );
  }

  await page.goto('/admin/folder-permissions');
  await page.getByRole('button', { name: 'Expand Familia', exact: true }).click();
  const birthday = page.getByRole('row').filter({ hasText: 'Cumpleaños' });
  await birthday.getByRole('checkbox').check();
  await expect(page.getByRole('link', { name: 'Vacía' })).toHaveCount(0);

  const opened = context.waitForEvent('page');
  await page.getByRole('link', { name: '2020 03 04 Fallas', exact: true }).click();
  const tab = await opened;
  await expect(tab).toHaveURL(/\/folders\?path=.*Valencia$/);
  await expect(tab.getByText('b.jpg')).toBeVisible();
  await expect(birthday.getByRole('checkbox')).toBeChecked();
  await tab.close();
});
