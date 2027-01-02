import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';

test('gives someone access to the folders where they appear, and saves it', async ({ page, data }) => {
  data.user.isAdmin = true;
  const users = [
    { ...factory.user({ name: 'Padre' }), email: 'padre@x.com', isAdmin: false },
    { ...factory.user({ name: 'Sara Navarro' }), email: 'sara@x.com', isAdmin: false },
  ].map(({ id, name, email, isAdmin }) => ({ id, name, email, isAdmin }));
  const table = {
    root: '/nas',
    groups: { Familia: ['padre@x.com'] },
    units: [
      { path: 'Familia', groups: { Familia: 'edit' }, people: {} },
      { path: 'Personal', groups: {}, people: {} },
    ],
  };
  const folders = [
    { path: 'Familia/2010 Boda', photos: 12, total: 140 },
    { path: 'Familia/2010 Boda/Banquete', photos: 0, total: 30 },
    { path: 'Familia/2012 Playa', photos: 3, total: 25 },
    { path: 'Personal/Cartas', photos: 1, total: 2 },
  ];
  await page.route('**/api/admin/folder-permissions/panel', (route) =>
    route.fulfill({ json: { table, users, folders: folders.map(({ path }) => path) } }),
  );
  await page.route('**/api/admin/folder-permissions/people', (route) =>
    route.fulfill({ json: [{ name: 'Sara Navarro', personIds: ['s1'] }] }),
  );
  await page.route('**/api/admin/folder-permissions/people/folders', (route) => route.fulfill({ json: folders }));
  await page.route('**/api/folder-permissions/view/paths', (route) =>
    route.fulfill({ json: folders.map(({ path }) => path) }),
  );
  await page.route('**/api/admin/folder-permissions/table/status', (route) =>
    route.fulfill({ json: { running: false } }),
  );
  await page.route('**/api/admin/folder-permissions/table', (route) =>
    route.fulfill({ json: { running: false, applied: true, actions: [], warnings: [], errors: [] } }),
  );

  await page.route('https://js.stripe.com/**', (route) => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/admin/folder-permissions');
  await page.getByRole('button', { name: /^Groups/ }).click();
  const card = page.getByTestId('folder-permissions-appearances');
  await card.getByRole('combobox', { name: 'Account' }).selectOption('sara@x.com');
  await expect(card.getByRole('checkbox', { name: 'Familia/2010 Boda' })).toBeChecked();
  await expect(card.getByRole('checkbox', { name: 'Personal/Cartas' })).not.toBeChecked();
  await card.getByRole('button', { name: 'Give access' }).click();

  const request = page.waitForRequest((request) => request.method() === 'PUT' && request.url().endsWith('/table'));
  await page.getByRole('button', { name: 'Save and apply' }).click();
  const sent = await request;
  const saved = sent.postDataJSON() as { units: Record<string, { people: Record<string, string> }> };
  expect(Object.fromEntries(Object.entries(saved.units).map(([path, { people }]) => [path, people]))).toEqual({
    Familia: {},
    Personal: {},
    'Familia/2010 Boda': { 'sara@x.com': 'edit' },
    'Familia/2010 Boda/Banquete': { 'sara@x.com': 'none' },
    'Familia/2012 Playa': { 'sara@x.com': 'edit' },
  });
});
