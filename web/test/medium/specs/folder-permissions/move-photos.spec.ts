import { Route } from '#lib/route.ts';
import type { MockData } from '#test/common/data.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';
import { AlbumUserRole } from '@immich/sdk';
import type { Page } from '@playwright/test';

const folderOwner = factory.user({ name: 'Familia' });

const newPhoto = (folder: string, originalFileName: string) =>
  factory.asset({ ownerId: folderOwner.id, originalPath: `/${folder}/${originalFileName}`, originalFileName });

const mockFolders = async (page: Page, data: MockData, onMove?: (ids: string[]) => void) => {
  await page.route('**/api/folder-permissions/me', (route) =>
    route.fulfill({ json: { editableOwnerIds: [folderOwner.id], archiveRoot: null } }),
  );
  await page.route('**/api/folder-permissions/view/paths', (route) =>
    route.fulfill({ json: data.uniqueOriginalPaths() }),
  );
  await page.route('**/api/folder-permissions/view/assets?*', (route, request) =>
    route.fulfill({ json: data.assetsByOriginalPath(new URL(request.url()).searchParams.get('path')!) }),
  );
  await page.route('**/api/admin/folder-permissions/folders', (route) =>
    route.fulfill({ json: { folders: ['Familia', 'Familia/Boda', 'Familia/Playa'] } }),
  );
  await page.route('**/api/admin/folder-permissions/move', async (route, request) => {
    const { assetIds, folder } = request.postDataJSON() as { assetIds: string[]; folder: string };
    for (const asset of data.timelineAssets()) {
      if (assetIds.includes(asset.id)) {
        asset.originalPath = `/${folder}/${asset.originalFileName}`;
      }
    }
    onMove?.(assetIds);
    await route.fulfill({ json: { moved: assetIds.length, movedIds: assetIds, alreadyThere: 0, skipped: 0 } });
  });
};

const moveSelectedToPlaya = async (page: Page) => {
  await page.getByLabel('menu', { exact: true }).click();
  const option = page.getByRole('menuitem', { name: 'Move to folder' });
  await expect(option, 'the menu has finished opening').toBeInViewport({ ratio: 1 });
  await option.click();
  const modal = page.getByRole('dialog');
  await modal.getByPlaceholder('Search folder').fill('Playa');
  await modal.getByRole('button', { name: 'Familia/Playa' }).click();
  await modal.getByRole('button', { name: 'Move', exact: true }).click();
};

test.describe('moving photos to another folder', () => {
  test('they leave the open folder and appear in the other one without reloading', async ({ page, data, app }) => {
    const [moved, kept, other] = [
      newPhoto('Familia/Boda', 'a.jpg'),
      newPhoto('Familia/Boda', 'b.jpg'),
      newPhoto('Familia/Playa', 'c.jpg'),
    ];
    data.addAssets([moved, kept, other]);
    await mockFolders(page, data);
    await page.goto(Route.folders({ path: '/Familia/Playa' }));
    await expect(app.timeline.thumbnail(other)).toBeVisible();
    await page.getByRole('link', { name: 'Boda' }).first().click();
    await app.timeline.select(moved);

    await moveSelectedToPlaya(page);

    await expect(app.timeline.thumbnail(moved)).toHaveCount(0);
    await expect(app.timeline.thumbnail(kept)).toBeVisible();
    await page.getByRole('link', { name: 'Playa' }).first().click();
    await expect(app.timeline.thumbnail(other)).toBeVisible();
    await expect(app.timeline.thumbnail(moved)).toBeVisible();
  });

  for (const { name, isFolder } of [
    { name: 'they leave the album of the folder', isFolder: true },
    { name: 'they stay in an album of a person', isFolder: false },
  ]) {
    test(name, async ({ page, data, app }) => {
      const [moved, kept] = [newPhoto('Familia/Boda', 'a.jpg'), newPhoto('Familia/Boda', 'b.jpg')];
      const me = { user: data.user, role: isFolder ? AlbumUserRole.Viewer : AlbumUserRole.Owner };
      const owner = { user: folderOwner, role: isFolder ? AlbumUserRole.Owner : AlbumUserRole.Viewer };
      const album = factory.album({ albumName: 'Familia/Boda', albumUsers: isFolder ? [owner, me] : [me, owner] });
      data.addAssets([moved, kept]).addAlbums(album).addToAlbum(album.id, [moved, kept]);
      await mockFolders(page, data, (ids) => {
        if (isFolder) {
          data.removeFromAlbum(album.id, ids);
        }
      });
      await page.goto(Route.viewAlbum(album));
      await app.timeline.select(moved);

      await moveSelectedToPlaya(page);

      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(app.timeline.thumbnail(kept)).toBeVisible();
      await expect(app.timeline.thumbnail(moved)).toHaveCount(isFolder ? 0 : 1);
    });
  }
});
