import { expect, test } from '#test/medium/fixtures.ts';

const matrix = [
  [-1, 0, 1],
  [0, 1, 0],
];
const pairs = ['1', '2', '3'].map((name) => ({
  vieja: `Navidades/Scan_${name}.JPG`,
  nueva: `Camera Scan/${name}.jpg`,
  principal: true,
  matriz_vieja_a_nueva: matrix,
}));

const toPhoto = (id: string, folder: string, name: string, width: number, height: number) => ({
  id,
  folder,
  name,
  width,
  height,
});

const previews = pairs.map(({ vieja, nueva }, index) => ({
  newPath: nueva,
  oldPath: vieja,
  problem: index === 2 ? 'smaller' : undefined,
  missing: [],
  fresh: toPhoto(
    `new-${index}`,
    'Familia/Camera Scan',
    nueva.split('/', 2)[1],
    index ? 4000 : 6000,
    index ? 6000 : 4000,
  ),
  old: toPhoto(`old-${index}`, 'Familia/Navidades', vieja.split('/', 2)[1], index ? 1200 : 1800, index ? 1800 : 1200),
  folder: 'Familia/Navidades',
  name: nueva.split('/', 2)[1],
  others: [toPhoto('other', 'Familia/Viajes', 'Scan10007.JPG', 900, 600)],
  faces: [{ name: 'Luis', before: [0.1, 0.1, 0.25, 0.35], after: [0.75, 0.1, 0.9, 0.35] }],
  addedPeople: ['Ana'],
  likeness: 0.9,
  date: '1987-12-25T21:00:00.000Z',
  timeZone: null,
  hasDate: index === 0,
  description: 'Cena de Navidad',
  rating: 4,
  latitude: null,
  longitude: null,
  tags: ['Navidad'],
  unused: [],
}));

const names = [{ id: 'a', folder: 'Familia/Navidades', from: 'Scan_78.JPG', to: 'CAM_SCAN_01654.jpg' }];

const picture = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 20" preserveAspectRatio="none"><rect width="30" height="20" fill="#789"/></svg>`;

test('replaces the chosen photos of a list, after a look at each pair', async ({ page, data, app }) => {
  data.user.isAdmin = true;
  const replaced: string[] = [];
  await page.route('**/api/admin/folder-permissions/**', (route, request) => {
    if (request.url().endsWith('/replacement/preview')) {
      return route.fulfill({ json: previews });
    }
    if (request.url().endsWith('/replacement/names')) {
      return route.fulfill({ json: request.method() === 'POST' ? { renamed: 1 } : names });
    }
    if (request.url().endsWith('/replacement')) {
      const { items } = request.postDataJSON() as { items: { newPath: string }[] };
      replaced.push(...items.map(({ newPath }) => newPath));
      return route.fulfill({ json: { replaced: items.map(({ newPath }) => ({ newPath, id: 'old' })), skipped: [] } });
    }
    return route.fulfill({ json: { table: { root: '/mnt/nas', units: [], groups: {} }, users: [], folders: [] } });
  });
  await page.route('**/api/folder-permissions/view/paths', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/assets/*/thumbnail*', (route) =>
    route.fulfill({ contentType: 'image/svg+xml', body: picture }),
  );

  await page.goto('/admin/folder-permissions');
  await page.getByRole('tab', { name: 'Replace photos' }).click();
  await page.getByLabel('Choose the list of pairs').setInputFiles({
    name: 'pairs.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ parejas: pairs })),
  });

  await expect(page.getByText('Scan_78.JPG → CAM_SCAN_01654.jpg')).toBeVisible();
  const cards = page.getByTestId('replace-card');
  await expect(cards).toHaveCount(2);
  await cards.nth(1).getByRole('checkbox').uncheck();
  await page.getByRole('button', { name: 'Replace 1' }).click();
  await app.dialogButton('Replace 1').click();
  await expect(cards).toHaveCount(1);
  expect(replaced).toEqual(['Camera Scan/1.jpg']);
});
