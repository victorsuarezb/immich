import { Route } from '#lib/route.ts';
import type { MockData } from '#test/common/data.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';
import { AlbumUserRole } from '@immich/sdk';
import type { Page } from '@playwright/test';

const folderOwner = factory.user({ name: 'Familia' });

const newPhoto = (folder: string, originalFileName: string) =>
  factory.asset({ ownerId: folderOwner.id, originalPath: `/nas/${folder}/${originalFileName}`, originalFileName });

const mockFolders = async (page: Page, data: MockData) => {
  await page.route('**/api/folder-permissions/me', (route) =>
    route.fulfill({ json: { editableOwnerIds: [folderOwner.id], archiveRoot: '/nas' } }),
  );
  await page.route('**/api/folder-permissions/view/paths', (route) =>
    route.fulfill({ json: data.uniqueOriginalPaths().map((path) => path.replace('/nas/', '')) }),
  );
  await page.route('**/api/folder-permissions/view/assets?*', (route, request) =>
    route.fulfill({ json: data.assetsByOriginalPath(`nas/${new URL(request.url()).searchParams.get('path')}`) }),
  );
  await page.route('**/api/admin/folder-permissions/rename-folder', async (route, request) => {
    const { folder, name } = request.postDataJSON() as { folder: string; name: string };
    const to = [...folder.split('/').slice(0, -1), name].join('/');
    for (const asset of data.timelineAssets()) {
      if (asset.originalPath.startsWith(`/nas/${folder}/`)) {
        asset.originalPath = asset.originalPath.replace(`/nas/${folder}/`, () => `/nas/${to}/`);
      }
    }
    await route.fulfill({ json: { folder: to, photos: 1 } });
  });
};

test.describe('renaming a folder', () => {
  test('a folder without photos of its own gets the new name in the folder view', async ({ page, data, app }) => {
    const [first, second, other] = [
      newPhoto('Familia/0 Volcados DVD/DVD 17', 'a.jpg'),
      newPhoto('Familia/0 Volcados DVD/DVD 32', 'b.jpg'),
      newPhoto('Familia/Playa', 'c.jpg'),
    ];
    data.addAssets([first, second, other]);
    await mockFolders(page, data);
    await page.goto(Route.folders({ path: 'Familia/0 Volcados DVD' }));

    await page.getByRole('button', { name: 'Rename folder' }).click();
    await page.getByLabel('New name').fill('ZZ Volcados DVD');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();

    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(/ZZ/);
    await expect(page.getByRole('link', { name: 'ZZ Volcados DVD' }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: '0 Volcados DVD', exact: true })).toHaveCount(0);
    await page.getByRole('link', { name: 'DVD 17' }).first().click();
    await expect(app.timeline.thumbnail(first)).toBeVisible();
    await page.goto(Route.folders({ path: 'Familia' }));
    await expect(page.getByRole('button', { name: 'Rename folder' })).toHaveCount(0);
  });

  test('the album of a folder offers the folders above it', async ({ page, data, app }) => {
    const photo = newPhoto('Familia/0 Volcados DVD/DVD 17', 'a.jpg');
    const album = factory.album({
      albumName: 'Familia/0 Volcados DVD/DVD 17',
      albumUsers: [
        { user: folderOwner, role: AlbumUserRole.Owner },
        { user: data.user, role: AlbumUserRole.Viewer },
      ],
    });
    data.addAssets([photo]).addAlbums(album).addToAlbum(album.id, [photo]);
    await mockFolders(page, data);
    await page.goto(Route.viewAlbum(album));

    await page.getByRole('button', { name: 'Rename folder' }).click();
    await expect(page.getByRole('radio')).toHaveCount(2);
    await page.getByRole('radio', { name: 'Familia/0 Volcados DVD', exact: true }).check();
    await page.getByLabel('New name').fill('ZZ Volcados DVD');
    const request = page.waitForRequest('**/rename-folder');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();

    const sent = await request;
    expect(sent.postDataJSON()).toEqual({ folder: 'Familia/0 Volcados DVD', name: 'ZZ Volcados DVD' });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(app.timeline.thumbnail(photo)).toBeVisible();
  });
});
